//! openbelt: OpenBelt from a terminal. `install` signs in once and sets OpenBelt up in your agents;
//! every other command comes from the workspace's MCP tools (commands.rs), so the CLI and the server
//! never disagree about what there is.

mod agents;
mod auth;
mod bridge;
mod checkout;
mod commands;
mod mcp;
mod output;
mod server;
mod setup;
mod update;

use commands::Error;
use mcp::{Failure, Session};
use output::{bold, dim, red};
use std::path::PathBuf;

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
        "open" => {
            "openbelt open [app] [options]\n\n\
             Open your OpenBelt workspace (or one of its apps) in your browser.\n\n\
             Options:\n  \
               --no-open              Print the URL without opening a browser"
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
        "install" | "login" | "logout" | "open" | "status" | "update" | "uninstall"
    ) && asked_for_help(rest)
    {
        setup_help(first);
        return 0;
    }
    let result = match first {
        "mcp" => return bridge::run(),
        "install" => setup::install(rest),
        "login" => setup::login(rest),
        "logout" => setup::logout(rest),
        "open" => server::open_command(rest),
        "status" => server::status(rest),
        "update" => server::update_command(rest),
        "uninstall" => setup::uninstall(rest),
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
    if let Some(result) = checkout::command(&mut s, args) {
        return result;
    }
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
