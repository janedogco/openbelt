//! Local commands that inspect or act on the signed-in workspace: `open`, `update`, and `status`.

use crate::agents;
use crate::auth::{self, Credentials};
use crate::commands::Error;
use crate::mcp::{Failure, Session};
use crate::output::{bold, dim, red};
use crate::setup::{host, managed_bin_dir, no_open, open, tilde};
use crate::update;
use serde_json::json;
use std::path::Path;

pub fn open_command(args: &[String]) -> Result<(), Error> {
    let mut no_open_flag = false;
    let mut app: Option<String> = None;
    for a in args {
        match a.as_str() {
            "--no-open" => no_open_flag = true,
            other if other.starts_with('-') => {
                return Err(Error::Usage(format!(
                    "unknown option {other} for open; openbelt open [app] [--no-open]"
                )));
            }
            pos => {
                if app.is_some() {
                    return Err(Error::Usage(format!(
                        "unexpected argument {pos}; openbelt open [app] [--no-open]"
                    )));
                }
                app = Some(pos.to_string());
            }
        }
    }
    let Some(credentials) = auth::load() else {
        return Err(Error::Usage(
            "not signed in; run `openbelt install` first".into(),
        ));
    };
    let target = if let Some(name) = app {
        let mut s = Session::open(credentials)?;
        let info = s.call("app_info", json!({ "app": name }))?;
        info["url"]
            .as_str()
            .filter(|u| !u.is_empty())
            .ok_or_else(|| Error::Failed(Failure::Error(format!("app {name} has no URL"))))?
            .to_string()
    } else {
        workspace_open_url(&credentials)
    };
    println!("{target}");
    if !no_open(no_open_flag) {
        let _ = open(&target);
    }
    Ok(())
}

fn workspace_open_url(credentials: &Credentials) -> String {
    if let Ok(who) =
        Session::open(credentials.clone()).and_then(|mut s| s.call("whoami", json!({})))
        && let Some(mcp_url) = who["agent"]["mcp_url"].as_str()
    {
        let base = mcp_url
            .strip_suffix("/mcp")
            .unwrap_or(mcp_url)
            .trim_end_matches('/');
        if base.starts_with("http://") || base.starts_with("https://") {
            return base.to_string();
        }
    }
    if host(&credentials.url).eq_ignore_ascii_case("openbelt.com") {
        format!("{}/start", credentials.url.trim_end_matches('/'))
    } else {
        credentials.url.clone()
    }
}

pub fn update_command(args: &[String]) -> Result<(), Error> {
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

pub fn status(args: &[String]) -> Result<(), Error> {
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
        let hint = if credentials.is_some() {
            "none have OpenBelt's MCP server yet: `openbelt` commands work as they are; `openbelt install` adds it to your agents"
        } else {
            "none configured (run `openbelt install` to add OpenBelt to your agents)"
        };
        println!("  {}", dim(hint));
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
