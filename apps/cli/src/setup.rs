//! Workspace sign-in and agent setup lifecycle: `install`, `login`, `logout`, and `uninstall`.

use crate::agents;
use crate::auth::{self, Credentials};
use crate::commands::{self, Error};
use crate::mcp::{Failure, Session};
use crate::output::{self, bold, dim};
use crate::update;
use std::path::{Path, PathBuf};

#[derive(Default)]
struct SetupFlags {
    url: Option<String>,
    token: Option<String>,
    agents: Vec<&'static agents::Agent>,
    all_agents: bool,
    no_agents: bool,
    yes: bool,
    no_open: bool,
    wait: bool,
}

impl SetupFlags {
    /// Serialized agent selection for `pending.json` so `login --wait` sets up the same agents.
    fn saved_agent_args(&self) -> Vec<String> {
        if self.no_agents {
            return vec!["-a".into(), "none".into()];
        }
        if self.all_agents {
            return vec!["--all-agents".into()];
        }
        let mut out = Vec::new();
        for a in &self.agents {
            out.push("-a".into());
            out.push(a.id.into());
        }
        out
    }

    fn has_explicit_agents(&self) -> bool {
        self.no_agents || self.all_agents || !self.agents.is_empty()
    }
}

fn known_agent_ids() -> String {
    agents::AGENTS
        .iter()
        .map(|a| a.id)
        .collect::<Vec<_>>()
        .join(", ")
}

fn parse_agent_name(raw: &str, flags: &mut SetupFlags) -> Result<(), Error> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "*" | "all" => flags.all_agents = true,
        "none" => flags.no_agents = true,
        _ => {
            let agent = agents::find(raw).ok_or_else(|| {
                Error::Usage(format!(
                    "no agent {raw}; choose from {} (or '*' for all, 'none' for none)",
                    known_agent_ids()
                ))
            })?;
            if !flags.agents.iter().any(|a| a.id == agent.id) {
                flags.agents.push(agent);
            }
        }
    }
    Ok(())
}

fn parse_setup_flags(
    command: &str,
    args: &[String],
    allow_wait: bool,
) -> Result<SetupFlags, Error> {
    let mut flags = SetupFlags::default();
    let mut i = 0;
    while i < args.len() {
        let a = args[i].as_str();
        i += 1;
        match a {
            "-y" | "--yes" if !allow_wait => flags.yes = true,
            "--no-open" => flags.no_open = true,
            "--all-agents" => flags.all_agents = true,
            "--wait" if allow_wait => flags.wait = true,
            "--token" => {
                let v = args
                    .get(i)
                    .filter(|v| !v.starts_with("--"))
                    .ok_or_else(|| Error::Usage("--token needs a value".into()))?;
                i += 1;
                flags.token = Some(v.clone());
            }
            s if s.starts_with("--token=") => {
                let v = &s["--token=".len()..];
                if v.is_empty() {
                    return Err(Error::Usage("--token needs a value".into()));
                }
                flags.token = Some(v.to_string());
            }
            "-a" | "--agent" => {
                let start = i;
                while let Some(name) = args.get(i).filter(|v| !v.starts_with('-')) {
                    i += 1;
                    parse_agent_name(name, &mut flags)?;
                }
                if i == start {
                    return Err(Error::Usage(format!(
                        "{a} needs at least one agent name ({}, '*' or 'none')",
                        known_agent_ids()
                    )));
                }
            }
            s if s.starts_with("--agent=") => {
                let v = &s["--agent=".len()..];
                if v.is_empty() {
                    return Err(Error::Usage("--agent needs a name".into()));
                }
                parse_agent_name(v, &mut flags)?;
            }
            s if s.starts_with('-') => {
                return Err(Error::Usage(format!(
                    "unknown option {s} for {command}; run `openbelt {command} --help`"
                )));
            }
            pos => {
                if flags.url.is_some() {
                    return Err(Error::Usage(format!(
                        "unexpected argument {pos}; openbelt {command} [workspace url]"
                    )));
                }
                flags.url = Some(pos.to_string());
            }
        }
    }
    if flags.no_agents && (flags.all_agents || !flags.agents.is_empty()) {
        return Err(Error::Usage(
            "--agent none can't be combined with other agent names".into(),
        ));
    }
    Ok(flags)
}

fn sign_in(url: &str, flags: &SetupFlags) -> Result<Credentials, Error> {
    if let Some(token) = &flags.token {
        return Ok(Credentials {
            url: url.to_string(),
            how: auth::How::Token {
                token: token.clone(),
            },
        });
    }
    let no_open = no_open(flags.no_open);
    let previous = auth::load();
    let spinner = cliclack::spinner();
    let c = auth::sign_in(url, previous.as_ref(), &|link, code| {
        let opened = !no_open && open(link);
        let _ = cliclack::log::step(format!(
            "{} and check it shows {}:\n{link}",
            if opened {
                "Your browser opened this link"
            } else {
                "Open this link on any device"
            },
            bold(code)
        ));
        spinner.start(format!("Waiting for you to sign in to {}", host(url)));
    })
    .map_err(|e| {
        spinner.error(&e);
        Error::Failed(Failure::Error(e))
    })?;
    spinner.stop(format!("Signed in to {}", bold(&host(url))));
    Ok(c)
}

/// Over SSH a browser would open on the far machine, if at all: the person opens the link where they are.
pub fn no_open(explicit: bool) -> bool {
    explicit
        || std::env::var_os("SSH_CONNECTION").is_some()
        || std::env::var_os("SSH_TTY").is_some()
}

/// How `install` gets its sign-in. In a terminal, it waits for the person. Run by an agent (`-y`, or no terminal), a
/// device sign-in only starts: it prints the code the page shows and ends at once, so the agent can tell the person
/// that code, then wait with `openbelt login --wait`. The agent sees a command's output only once it has ended.
fn signed_in(
    url: &str,
    flags: &SetupFlags,
    interactive: bool,
) -> Result<Option<Credentials>, Error> {
    if interactive || flags.token.is_some() {
        return sign_in(url, flags).map(Some);
    }
    let previous = auth::load();
    let mut p =
        auth::start(url, previous.as_ref()).map_err(|e| Error::Failed(Failure::Error(e)))?;
    p.agents = flags.saved_agent_args();
    auth::save_pending(&p).map_err(|e| Error::Failed(Failure::Error(e)))?;
    let opened = !no_open(flags.no_open) && open(&p.link);
    let command = std::env::current_exe()
        .map(|p| p.display().to_string())
        .unwrap_or_else(|_| "openbelt".into());
    let tell = if opened {
        format!(
            "A page opened. Check that it shows {}, click Continue, then sign in.",
            p.user_code
        )
    } else {
        format!(
            "Open {} and check that it shows {}, click Continue, then sign in.",
            p.link, p.user_code
        )
    };
    let _ = cliclack::outro(format!(
        "Sign-in started at {}\nCode: {}\nTell the person now, with the code: \"{tell}\"\nThen run: {command} login --wait (it returns once they've signed in, and sets up this agent)",
        p.link, p.user_code
    ));
    Ok(None)
}

/// Opens the link in a browser: true when the opener hands it off, or still runs after a moment. xdg-open stays in the
/// foreground as long as a browser it had to start runs, so it's never waited for to the end: an agent sees `install -y`'s
/// code only once the command ends.
pub fn open(link: &str) -> bool {
    use std::time::{Duration, Instant};
    let cmd = if cfg!(target_os = "macos") {
        ("open", vec![link])
    } else if cfg!(windows) {
        ("cmd", vec!["/c", "start", "", link])
    } else {
        ("xdg-open", vec![link])
    };
    let Ok(mut opener) = std::process::Command::new(cmd.0)
        .args(cmd.1)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
    else {
        return false;
    };
    let until = Instant::now() + Duration::from_millis(1500);
    while Instant::now() < until {
        match opener.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(_) => return false,
        }
    }
    true
}

pub fn host(url: &str) -> String {
    url.split_once("://")
        .map(|(_, h)| h.to_string())
        .unwrap_or_else(|| url.to_string())
}

pub fn install(args: &[String]) -> Result<(), Error> {
    let flags = parse_setup_flags("install", args, false)?;
    let interactive = output::stdin_is_tty() && output::is_tty() && !flags.yes;
    let _ = cliclack::intro(" openbelt ");
    let saved = auth::load();
    // The install script says where it came from (OPENBELT_FROM): sign in there without asking, since an agent's shell
    // can look like a terminal (a PTY) that no one answers.
    let from = std::env::var("OPENBELT_FROM")
        .ok()
        .filter(|f| !f.is_empty());
    let typed = match flags
        .url
        .clone()
        .or_else(|| saved.as_ref().map(|c| c.url.clone()))
        .or(from)
    {
        Some(u) => u,
        None if interactive => cliclack::input("OpenBelt address")
            .placeholder("https://openbelt.com")
            .interact()
            .map_err(|_| Error::Usage("nothing changed".into()))?,
        None => return Err(Error::Usage("openbelt install <workspace url>".into())),
    };
    let url = auth::origin(&typed).map_err(Error::Usage)?;
    let credentials = match &saved {
        Some(c) if c.url == url && flags.token.is_none() => c.clone(),
        _ => match signed_in(&url, &flags, interactive)? {
            Some(c) => c,
            None => return Ok(()),
        },
    };
    set_up(&url, credentials, &flags, interactive)
}

/// After the sign-in: check it, save it, and add OpenBelt to the agents chosen.
fn set_up(
    url: &str,
    mut credentials: Credentials,
    flags: &SetupFlags,
    interactive: bool,
) -> Result<(), Error> {
    let url = url.to_string();
    let spinner = cliclack::spinner();
    spinner.start("Checking the connection");
    let mut s = match Session::open(credentials.clone()) {
        Ok(s) => s,
        Err(Failure::SignedOut(_)) => {
            spinner.stop("Your saved sign-in has ended");
            credentials = match signed_in(&url, flags, interactive)? {
                Some(c) => c,
                None => return Ok(()),
            };
            Session::open(credentials.clone())?
        }
        Err(e) => {
            spinner.error("Couldn't connect");
            return Err(Error::Failed(e));
        }
    };
    let who = s.call("whoami", serde_json::json!({}))?;
    auth::save(&s.credentials).map_err(|e| Error::Failed(Failure::Error(e)))?;
    spinner.stop(format!(
        "Connected to {} as {}",
        bold(&host(&url)),
        who["person"]["email"].as_str().unwrap_or("you")
    ));

    let exe = std::env::current_exe().ok();
    let command = exe
        .as_ref()
        .map(|p| p.display().to_string())
        .unwrap_or_else(|| "openbelt".into());

    if let Some(exe) = &exe {
        for (other, ahead) in agents::other_binaries(exe) {
            let where_ = if ahead {
                ", ahead of this one on PATH"
            } else {
                ""
            };
            let _ = cliclack::log::warning(format!(
                "Another openbelt is at {}{where_}; remove it so your terminal and agents run the same one.",
                tilde(&other)
            ));
        }
    }

    let found: Vec<&agents::Agent> = agents::AGENTS.iter().filter(|a| a.installed()).collect();
    let caller = agents::calling().and_then(agents::find);
    let mut picked_caller_only = false;
    let chosen: Vec<&agents::Agent> = if flags.no_agents {
        vec![]
    } else if flags.all_agents {
        found.clone()
    } else if !flags.agents.is_empty() {
        flags.agents.clone()
    } else if !interactive {
        match caller {
            Some(a) => {
                picked_caller_only = true;
                vec![a]
            }
            None => found.clone(),
        }
    } else {
        let mut pick =
            cliclack::multiselect("Set OpenBelt up in these agents for you?").required(false);
        // The agents found on this machine first, already ticked; the rest after them.
        let (here, missing): (Vec<_>, Vec<_>) = agents::AGENTS.iter().partition(|a| a.installed());
        for a in here {
            pick = pick.item(a.id, a.name, "found");
        }
        for a in missing {
            pick = pick.item(a.id, a.name, "not found");
        }
        let ids: Vec<&str> = pick
            .initial_values(found.iter().map(|a| a.id).collect())
            .interact()
            .map_err(|_| Error::Usage("signed in; no agents changed".into()))?;
        ids.iter().filter_map(|id| agents::find(id)).collect()
    };

    let mut any_changed = false;
    if chosen.is_empty() {
        let _ = cliclack::note(
            "Any agent: add OpenBelt as an MCP server",
            format!(
                "{{ \"mcpServers\": {{ \"openbelt\": {{ \"command\": \"{command}\", \"args\": [\"mcp\"] }} }} }}"
            ),
        );
    } else {
        let lines: Vec<String> = chosen
            .iter()
            .map(|a| match a.configure(&command) {
                Ok(agents::Outcome::Conflict) => format!(
                    "! {:<18} {} already has a different server named openbelt; left unchanged",
                    a.name,
                    dim(&tilde(&a.file()))
                ),
                Ok(o) => {
                    if matches!(o, agents::Outcome::Added | agents::Outcome::Updated) {
                        any_changed = true;
                    }
                    format!(
                        "✓ {:<18} {:<10} {}",
                        a.name,
                        o.word(),
                        dim(&tilde(&a.file()))
                    )
                }
                Err(e) => format!("✗ {:<18} {}", a.name, e),
            })
            .collect();
        let _ = cliclack::log::success(lines.join("\n"));
    }

    if picked_caller_only && let Some(caller) = caller {
        let others: Vec<&agents::Agent> = found
            .iter()
            .copied()
            .filter(|a| a.id != caller.id)
            .collect();
        if !others.is_empty() {
            let names = others.iter().map(|a| a.name).collect::<Vec<_>>().join(", ");
            let ids = others.iter().map(|a| a.id).collect::<Vec<_>>().join(" ");
            let _ = cliclack::log::info(format!(
                "Also found {names}. Add them too: openbelt install -a {ids}"
            ));
        }
        if !output::is_tty() {
            let _ = cliclack::log::info(format!(
                "Agent: OpenBelt's tools appear in {} once it reloads its MCP servers; if they don't show up, ask the user to restart {}.",
                caller.name, caller.name
            ));
        }
    }

    let ask = if any_changed {
        "Restart your agent and ask it to build an app."
    } else {
        "Ask your agent to build an app."
    };
    let _ = cliclack::outro(format!(
        "Done.\n\n   {ask}\n   Run {} to view your workspace.",
        output::command("openbelt open"),
    ));
    Ok(())
}

pub fn tilde(p: &Path) -> String {
    let h = auth::home().display().to_string();
    let s = p.display().to_string();
    if !h.is_empty() && s.starts_with(&h) {
        format!("~{}", &s[h.len()..])
    } else {
        s
    }
}

pub fn login(args: &[String]) -> Result<(), Error> {
    let flags = parse_setup_flags("login", args, true)?;
    if flags.wait {
        return login_wait(&flags);
    }
    if flags.has_explicit_agents() {
        return Err(Error::Usage(
            "-a / --all-agents only go with `openbelt install` or `openbelt login --wait`".into(),
        ));
    }
    let url = match flags.url.clone().or_else(|| auth::load().map(|c| c.url)) {
        Some(u) => auth::origin(&u).map_err(Error::Usage)?,
        None => return Err(Error::Usage("openbelt login <workspace url>".into())),
    };
    let c = sign_in(&url, &flags)?;
    Session::open(c.clone())?;
    auth::save(&c).map_err(|e| Error::Failed(Failure::Error(e)))?;
    Ok(())
}

/// Finishes the sign-in `openbelt install -y` started: waits for the person to approve the code, then sets up as install does.
fn login_wait(flags: &SetupFlags) -> Result<(), Error> {
    let p = auth::load_pending().ok_or_else(|| {
        Error::Usage("no sign-in is waiting: run `openbelt install -y` to start one".into())
    })?;
    let _ = cliclack::intro(" openbelt ");
    let spinner = cliclack::spinner();
    spinner.start(format!(
        "Waiting for you to sign in to {} (the page shows {})",
        host(&p.url),
        p.user_code
    ));
    let c = auth::finish(&p).map_err(|e| {
        spinner.error(&e);
        auth::forget_pending();
        Error::Failed(Failure::Error(e))
    })?;
    auth::forget_pending();
    spinner.stop(format!("Signed in to {}", bold(&host(&p.url))));
    // The agents install was told to set up, unless this command names its own.
    let setup_flags = if flags.has_explicit_agents() {
        parse_setup_flags("install", &flags.saved_agent_args(), false)?
    } else {
        parse_setup_flags("install", &p.agents, false)?
    };
    set_up(&p.url, c, &setup_flags, false)
}

pub fn logout(args: &[String]) -> Result<(), Error> {
    if let Some(other) = args.first() {
        return Err(Error::Usage(format!(
            "openbelt logout takes no arguments (got {other})"
        )));
    }
    match auth::load() {
        Some(c) => {
            auth::revoke(&c);
            auth::forget();
            commands::clear_cache();
            println!("Signed out of {}.", c.url);
        }
        None => println!("Not signed in."),
    }
    Ok(())
}

pub fn managed_bin_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("OPENBELT_INSTALL_DIR").filter(|v| !v.is_empty()) {
        return PathBuf::from(dir);
    }
    if let Some(dir) = std::env::var_os("XDG_BIN_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
    {
        return dir;
    }
    auth::home().join(".local/bin")
}

pub fn uninstall(args: &[String]) -> Result<(), Error> {
    if let Some(other) = args.first() {
        return Err(Error::Usage(format!(
            "openbelt uninstall takes no arguments (got {other})"
        )));
    }
    let mut had_error = false;
    if let Some(c) = auth::load() {
        auth::revoke(&c);
        println!("✓ Signed out of {}", c.url);
    }
    for a in agents::AGENTS {
        match a.remove() {
            Ok(agents::Outcome::Removed) => {
                println!("✓ Removed openbelt from {} ({})", a.name, tilde(&a.file()));
            }
            Ok(agents::Outcome::Conflict) => {
                println!(
                    "! {} has a server named openbelt that openbelt didn't write; left it unchanged.",
                    tilde(&a.file())
                );
            }
            Ok(_) => {}
            Err(e) => {
                eprintln!("! Couldn't remove openbelt from {}: {e}", a.name);
                had_error = true;
            }
        }
    }
    auth::forget();
    auth::forget_pending();
    commands::clear_cache();
    update::clear_stamp();
    let lock = auth::file().with_file_name("credentials.lock");
    let _ = std::fs::remove_file(&lock);
    if let Some(dir) = auth::file().parent()
        && std::fs::remove_dir(dir).is_ok()
    {
        println!("✓ Removed {}", tilde(dir));
    }
    let cache_dir = std::env::var_os("XDG_CACHE_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| auth::home().join(".cache"))
        .join("openbelt");
    if std::fs::remove_dir(&cache_dir).is_ok() {
        println!("✓ Removed {}", tilde(&cache_dir));
    }

    let bin_name = if cfg!(windows) {
        "openbelt.exe"
    } else {
        "openbelt"
    };
    let installed_bin = managed_bin_dir().join(bin_name);
    let exe = std::env::current_exe()
        .ok()
        .and_then(|p| p.canonicalize().ok());
    let is_checkout = exe.as_deref().is_some_and(update::is_checkout);
    if !is_checkout && installed_bin.is_file() {
        let removed = if cfg!(windows) {
            let ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.as_millis());
            std::fs::rename(
                &installed_bin,
                std::env::temp_dir().join(format!("openbelt-{ms}.exe")),
            )
        } else {
            std::fs::remove_file(&installed_bin)
        };
        match removed {
            Ok(()) => println!("✓ Removed {}", tilde(&installed_bin)),
            Err(e) => {
                eprintln!(
                    "! Couldn't remove {} ({e}); delete it manually.",
                    tilde(&installed_bin)
                );
                had_error = true;
            }
        }
    }
    if had_error {
        Err(Error::Failed(Failure::Error(
            "uninstall finished with warnings".into(),
        )))
    } else {
        Ok(())
    }
}
