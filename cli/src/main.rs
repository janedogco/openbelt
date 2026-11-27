//! openbelt: OpenBelt from a terminal. `install` signs in once and sets OpenBelt up in your agents;
//! every other command comes from the workspace's MCP tools (commands.rs), so the CLI and the server
//! never disagree about what there is.

mod agents;
mod auth;
mod bridge;
mod commands;
mod mcp;
mod output;
mod update;

use auth::Credentials;
use commands::Error;
use mcp::{Failure, Session};
use output::{bold, dim, red};
use serde_json::json;
use std::path::{Path, PathBuf};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    std::process::exit(run(&args));
}

/// Reset SIGPIPE to default on Unix for terminal commands so `openbelt ... | head` exits cleanly
/// instead of panicking on a broken pipe. `openbelt mcp` keeps SIGPIPE ignored.
#[cfg(unix)]
fn reset_sigpipe() {
    unsafe extern "C" {
        fn signal(sig: i32, handler: usize) -> usize;
    }
    // SIGPIPE = 13, SIG_DFL = 0 on Linux and macOS.
    unsafe {
        signal(13, 0);
    }
}

/// The agent acting for the signed-in person (`--agent <name>`, else OPENBELT_AGENT): sent as the OpenBelt-Agent header on every
/// MCP request, so what it writes names it. `install` and `login` keep `--agent` for the agents they set up.
static AGENT: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();

pub fn agent_name() -> Option<&'static str> {
    AGENT
        .get_or_init(|| {
            std::env::var("OPENBELT_AGENT")
                .ok()
                .filter(|a| !a.is_empty())
        })
        .as_deref()
}

/// Takes a global `--agent <name>` (or `--agent=<name>`) out of a command's arguments.
fn take_agent(args: &[String]) -> Result<Vec<String>, Error> {
    let mut rest = Vec::with_capacity(args.len());
    let mut named = None;
    let mut it = args.iter();
    while let Some(a) = it.next() {
        if a == "--agent" {
            let v = it.next().ok_or_else(|| {
                Error::Usage(
                    "--agent <name>: the agent acting for you, like engine-architect".into(),
                )
            })?;
            named = Some(v.clone());
        } else if let Some(v) = a.strip_prefix("--agent=") {
            named = Some(v.to_string());
        } else {
            rest.push(a.clone());
        }
    }
    if let Some(n) = named {
        let _ = AGENT.set(Some(n));
    }
    Ok(rest)
}

fn asked_for_help(args: &[String]) -> bool {
    args.iter()
        .take_while(|a| a.as_str() != "--")
        .any(|a| a == "--help" || a == "-h")
}

fn setup_help(command: &str) {
    let text = match command {
        "install" => {
            "openbelt install [workspace url] [options]\n\n\
             Sign in to an OpenBelt workspace and add OpenBelt as an MCP server in your agents.\n\n\
             Options:\n  \
               -a, --agent <name>...  Set up these agents without asking ('*' for all, 'none' to print the MCP entry)\n  \
               --all-agents           Set up every agent found on this machine\n  \
               -y, --yes              Skip prompts (with no --token, starts sign-in and prints the code for login --wait)\n  \
               --token <token>        Sign in with an API token instead of the browser\n  \
               --no-open              Print the sign-in link without opening a browser"
        }
        "login" => {
            "openbelt login [workspace url] [options]\n\n\
             Sign in to an OpenBelt workspace, or finish a sign-in started by `openbelt install -y`.\n\n\
             Options:\n  \
               --wait                 Wait for the pending sign-in started by `openbelt install -y` and finish setup\n  \
               --token <token>        Sign in with an API token instead of the browser\n  \
               --no-open              Print the sign-in link without opening a browser\n  \
               -a, --agent <name>...  With --wait, override which agents to set up\n  \
               --all-agents           With --wait, set up every agent found on this machine"
        }
        "logout" => {
            "openbelt logout\n\nSign out of the current workspace, revoke OAuth tokens, and clear cached commands."
        }
        "status" => {
            "openbelt status [--json]\n\n\
             Show your workspace, sign-in, version, configured agents, and PATH status (works offline too).\n\n\
             Options:\n  \
               --json                 Print status as JSON"
        }
        "update" => {
            "openbelt update [--check]\n\n\
             Swap this binary for the signed-in workspace's newest build (checked by sha256).\n\n\
             Options:\n  \
               --check                Check without installing"
        }
        "uninstall" => {
            "openbelt uninstall\n\n\
             Sign out, remove OpenBelt from every agent config it added, clear local files, and remove the installed binary."
        }
        _ => return,
    };
    println!("{text}");
}

fn run(args: &[String]) -> i32 {
    let first = args.first().map(String::as_str).unwrap_or("");
    #[cfg(unix)]
    if first != "mcp" {
        reset_sigpipe();
    }
    let owned;
    let args = if matches!(first, "install" | "login") {
        args
    } else {
        match take_agent(args) {
            Ok(rest) => {
                owned = rest;
                &owned[..]
            }
            Err(Error::Usage(u)) => {
                eprintln!("usage: {u}");
                return 2;
            }
            Err(_) => return 1,
        }
    };
    let first = args.first().map(String::as_str).unwrap_or("");
    let rest = args.get(1..).unwrap_or_default();
    if matches!(
        first,
        "install" | "login" | "logout" | "status" | "update" | "uninstall"
    ) && asked_for_help(rest)
    {
        setup_help(first);
        return 0;
    }
    let result = match first {
        "mcp" => return bridge::run(),
        "install" => install(rest),
        "login" => login(rest),
        "logout" => logout(rest),
        "status" => status(rest),
        "update" => update_command(rest),
        "uninstall" => uninstall(rest),
        "--version" | "-v" | "version" => {
            match update::build_id() {
                Some(id) => println!("openbelt {} ({id})", env!("CARGO_PKG_VERSION")),
                None => println!("openbelt {}", env!("CARGO_PKG_VERSION")),
            }
            Ok(())
        }
        _ => server_command(args),
    };
    match result {
        Ok(()) => 0,
        Err(Error::Usage(u)) => {
            eprintln!("usage: {u}");
            2
        }
        Err(Error::Failed(Failure::Error(e))) => {
            eprintln!("{}", red(&e));
            1
        }
        Err(Error::Failed(Failure::SignedOut(e))) => {
            eprintln!("{}", red(&e));
            1
        }
    }
}

/// Every command the server's tools offer, `call`, and help.
fn server_command(args: &[String]) -> Result<(), Error> {
    let Some(credentials) = auth::load() else {
        println!(
            "{} openbelt install <workspace url>  {}\n",
            bold("Not signed in."),
            dim("(like https://acme.openbelt.app)")
        );
        for (u, s) in commands::SETUP {
            println!("  {:<44} {}", u, dim(s));
        }
        return if args.is_empty() || matches!(args[0].as_str(), "help" | "--help" | "-h") {
            Ok(())
        } else {
            Err(Error::Usage("sign in first".into()))
        };
    };
    let url = credentials.url.clone();
    let is_help = args.is_empty()
        || matches!(args[0].as_str(), "help" | "--help" | "-h")
        || args.iter().any(|a| matches!(a.as_str(), "--help" | "-h"));
    let mut s = match Session::open(credentials) {
        Ok(s) => s,
        Err(_) if is_help => return offline_help(&url, args),
        Err(e) => return Err(e.into()),
    };
    let cmds = match commands::load(&mut s) {
        Ok(c) => c,
        Err(_) if is_help => return offline_help(&url, args),
        Err(e) => return Err(e.into()),
    };
    // A refusal's hints name MCP calls; say them as the commands that make them.
    let done = in_cli_words(&mut s, &cmds, args).map_err(|e| match e {
        Error::Failed(Failure::Error(m)) => {
            Error::Failed(Failure::Error(output::translate(&m, &cmds)))
        }
        other => other,
    });
    if done.is_ok() {
        update::hint();
    }
    done
}

fn offline_help(url: &str, args: &[String]) -> Result<(), Error> {
    let Some(cmds) = commands::load_cached(url) else {
        for (u, s) in commands::SETUP {
            println!("  {:<44} {}", u, dim(s));
        }
        println!(
            "\n{}",
            dim(&format!(
                "Couldn't reach {url} — reconnect or sign in for workspace commands."
            ))
        );
        return Ok(());
    };
    if args.is_empty() || matches!(args[0].as_str(), "help" | "--help" | "-h") {
        commands::help_all(&cmds);
        return Ok(());
    }
    match commands::find(&cmds, args) {
        Some((cmd, _)) => {
            commands::help_one(&cmds, cmd);
            Ok(())
        }
        None if (args.len() == 1
            || args.len() == 2 && matches!(args[1].as_str(), "--help" | "-h"))
            && commands::help_group(&cmds, &args[0]) =>
        {
            Ok(())
        }
        None => Err(Error::Usage(format!(
            "openbelt has no command {}; openbelt --help lists them",
            args.join(" ")
        ))),
    }
}

fn in_cli_words(s: &mut Session, cmds: &[commands::Command], args: &[String]) -> Result<(), Error> {
    if args.is_empty() || matches!(args[0].as_str(), "help" | "--help" | "-h") {
        commands::help_all(cmds);
        return Ok(());
    }
    if args[0] == "call" {
        let tool = args
            .get(1)
            .ok_or_else(|| Error::Usage("openbelt call <tool> [json]".into()))?;
        let mut input = serde_json::json!({});
        let mut json_out = false;
        let mut out_path: Option<PathBuf> = None;
        let mut saw_input = false;
        let mut i = 2;
        while i < args.len() {
            match args[i].as_str() {
                "--json" => json_out = true,
                "--output" => {
                    i += 1;
                    let path = args
                        .get(i)
                        .filter(|v| !v.starts_with("--"))
                        .ok_or_else(|| Error::Usage("--output needs a path".into()))?;
                    out_path = Some(PathBuf::from(path));
                }
                a if a.starts_with("--output=") => {
                    out_path = Some(PathBuf::from(&a["--output=".len()..]));
                }
                j if !saw_input => {
                    input = serde_json::from_str(j)
                        .map_err(|e| Error::Usage(format!("the input isn't JSON: {e}")))?;
                    saw_input = true;
                }
                other => {
                    return Err(Error::Usage(format!(
                        "unexpected argument {other}; openbelt call <tool> [json]"
                    )));
                }
            }
            i += 1;
        }
        let r = s.call_with_output(tool, input, out_path.as_deref())?;
        output::show(&r, json_out || !output::is_tty(), cmds);
        return Ok(());
    }
    match commands::find(cmds, args) {
        Some((cmd, rest)) => commands::run(s, cmds, cmd, rest),
        None if (args.len() == 1
            || args.len() == 2 && matches!(args[1].as_str(), "--help" | "-h"))
            && commands::help_group(cmds, &args[0]) =>
        {
            Ok(())
        }
        None => Err(Error::Usage(format!(
            "openbelt has no command {}; openbelt --help lists them",
            args.join(" ")
        ))),
    }
}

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
fn no_open(explicit: bool) -> bool {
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
fn open(link: &str) -> bool {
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

fn host(url: &str) -> String {
    url.split_once("://")
        .map(|(_, h)| h.to_string())
        .unwrap_or_else(|| url.to_string())
}

fn install(args: &[String]) -> Result<(), Error> {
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
                Ok(o) => format!(
                    "✓ {:<18} {:<10} {}",
                    a.name,
                    o.word(),
                    dim(&tilde(&a.file()))
                ),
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

    let _ = cliclack::outro(format!(
        "Done. Try {} or ask your agent to build an app on OpenBelt.",
        bold("openbelt search <what you need>")
    ));
    Ok(())
}

fn tilde(p: &Path) -> String {
    let h = auth::home().display().to_string();
    let s = p.display().to_string();
    if !h.is_empty() && s.starts_with(&h) {
        format!("~{}", &s[h.len()..])
    } else {
        s
    }
}

fn login(args: &[String]) -> Result<(), Error> {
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

fn logout(args: &[String]) -> Result<(), Error> {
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

fn update_command(args: &[String]) -> Result<(), Error> {
    let mut check = false;
    for a in args {
        match a.as_str() {
            "--check" => check = true,
            other => {
                return Err(Error::Usage(format!(
                    "unknown option {other} for update; openbelt update [--check]"
                )));
            }
        }
    }
    match update::run(!check).map_err(|e| Error::Failed(Failure::Error(e)))? {
        update::Outcome::Current => println!("openbelt is up to date."),
        update::Outcome::Available => println!("A newer openbelt is out: openbelt update"),
        update::Outcome::Updated { from, to } => println!("Updated openbelt ({from} → {to})."),
    }
    Ok(())
}

fn managed_bin_dir() -> PathBuf {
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

fn uninstall(args: &[String]) -> Result<(), Error> {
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

fn status(args: &[String]) -> Result<(), Error> {
    let mut json_out = false;
    for a in args {
        match a.as_str() {
            "--json" => json_out = true,
            other => {
                return Err(Error::Usage(format!(
                    "unknown option {other} for status; openbelt status [--json]"
                )));
            }
        }
    }
    let credentials = auth::load();
    let exe = std::env::current_exe()
        .ok()
        .map(|p| p.canonicalize().unwrap_or(p));
    let build = update::build_id();
    let on_path = agents::on_path("openbelt");
    let configured: Vec<&agents::Agent> =
        agents::AGENTS.iter().filter(|a| a.configured()).collect();
    let (person, connect_err) = match &credentials {
        Some(c) => match Session::open(c.clone()).and_then(|mut s| s.call("whoami", json!({}))) {
            Ok(who) => (Some(who["person"].clone()), None),
            Err(Failure::Error(e) | Failure::SignedOut(e)) => (None, Some(e)),
        },
        None => (None, None),
    };

    if json_out {
        let body = json!({
            "signedIn": credentials.is_some(),
            "workspace": credentials.as_ref().map(|c| &c.url),
            "auth": credentials.as_ref().map(|c| match c.how {
                auth::How::Token { .. } => "token",
                auth::How::Oauth { .. } => "oauth",
            }),
            "connected": person.is_some(),
            "person": person,
            "error": connect_err,
            "version": env!("CARGO_PKG_VERSION"),
            "build": build,
            "executable": exe.as_ref().map(|p| p.display().to_string()),
            "onPath": on_path,
            "credentials": auth::file().display().to_string(),
            "agents": configured.iter().map(|a| json!({
                "id": a.id,
                "name": a.name,
                "file": a.file().display().to_string(),
            })).collect::<Vec<_>>(),
        });
        println!("{}", serde_json::to_string_pretty(&body).unwrap());
        return Ok(());
    }

    match &credentials {
        Some(c) => {
            println!(
                "{:<10} {}  {}",
                bold("Workspace"),
                c.url,
                dim(&format!("({})", c.describe()))
            );
            if let Some(p) = &person {
                println!(
                    "{:<10} {} {}",
                    bold("You"),
                    p["email"].as_str().unwrap_or("?"),
                    dim(&format!("({})", p["role"].as_str().unwrap_or("member")))
                );
            } else if let Some(err) = &connect_err {
                println!("{:<10} {}", bold("Connection"), red(err));
            }
        }
        None => {
            println!(
                "{:<10} {}",
                bold("Workspace"),
                dim("not signed in (run `openbelt install <workspace url>`)")
            );
        }
    }
    let ver = match &build {
        Some(id) => format!("{} ({id})", env!("CARGO_PKG_VERSION")),
        None => env!("CARGO_PKG_VERSION").to_string(),
    };
    println!(
        "{:<10} {}  {}",
        bold("Version"),
        ver,
        dim(&exe.as_ref().map(|p| tilde(p)).unwrap_or_default())
    );
    println!("{}", bold("Agents"));
    let shown: Vec<&agents::Agent> = agents::AGENTS
        .iter()
        .filter(|a| a.configured() || a.installed())
        .collect();
    if shown.is_empty() {
        println!(
            "  {}",
            dim("none configured (run `openbelt install` to add OpenBelt to your agents)")
        );
    } else {
        for a in shown {
            let mark = if a.configured() { "●" } else { "○" };
            println!("  {mark} {:<18} {}", a.name, dim(&tilde(&a.file())));
        }
    }
    if !on_path {
        let dir = exe
            .as_ref()
            .and_then(|p| p.parent().map(Path::to_path_buf))
            .unwrap_or_else(managed_bin_dir);
        println!(
            "{:<10} openbelt isn't on PATH; add {} to it",
            bold("Warning"),
            tilde(&dir)
        );
    }
    Ok(())
}
