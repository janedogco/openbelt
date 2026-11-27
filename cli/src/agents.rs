//! The agents `openbelt install` sets up and `openbelt uninstall` cleans up: where each keeps its
//! user-level MCP servers, and the entry that starts `openbelt mcp`. Files are edited in place and
//! written atomically through symlinks so other servers, settings, user keys, comments and layout stay.

use crate::auth::home;
use jsonc_parser::cst::{CstInputValue, CstRootNode};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
};

const BOM: char = '\u{feff}';

pub struct Agent {
    pub id: &'static str,
    pub name: &'static str,
    file: fn() -> PathBuf,
    bins: &'static [&'static str],
    dirs: &'static [&'static str],
    apps: &'static [&'static str],
    format: Format,
    key: &'static [&'static str],
    entry: fn(&str) -> Value,
}

enum Format {
    Json,
    Toml,
}

fn env_dir(var: &str, default: &str) -> PathBuf {
    std::env::var_os(var)
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home().join(default))
}

fn config_dir() -> PathBuf {
    std::env::var_os("XDG_CONFIG_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .unwrap_or_else(|| home().join(".config"))
}

fn app_support_dir() -> PathBuf {
    if cfg!(target_os = "macos") {
        home().join("Library/Application Support")
    } else if cfg!(windows) {
        env_dir("APPDATA", "AppData/Roaming")
    } else {
        config_dir()
    }
}

fn first_existing(files: Vec<PathBuf>) -> PathBuf {
    files
        .iter()
        .find(|f| f.exists())
        .cloned()
        .unwrap_or_else(|| files[0].clone())
}

fn opencode_file() -> PathBuf {
    let dir = config_dir().join("opencode");
    first_existing(vec![
        dir.join("opencode.json"),
        dir.join("opencode.jsonc"),
        dir.join(".opencode/opencode.json"),
        dir.join(".opencode/opencode.jsonc"),
    ])
}

fn opencode_entry(cmd: &str) -> Value {
    if opencode_1() {
        return json!({ "type": "local", "command": [cmd, "mcp"] });
    }
    let home_dir = home();
    let mut entry = json!({
        "type": "local",
        "command": [cmd, "mcp"],
        "pool": true,
    });
    if !home_dir.as_os_str().is_empty() {
        entry["cwd"] = json!(home_dir.display().to_string());
    }
    entry
}

fn windsurf_file() -> PathBuf {
    let primary = home().join(".codeium/windsurf/mcp_config.json");
    let cascade = if cfg!(windows) {
        app_support_dir()
    } else {
        config_dir()
    }
    .join("devin/mcp_config.json");
    if primary.exists() || !cascade.exists() {
        primary
    } else {
        cascade
    }
}

fn zed_file() -> PathBuf {
    if cfg!(windows) {
        app_support_dir().join("Zed/settings.json")
    } else if cfg!(target_os = "macos") {
        home().join(".config/zed/settings.json")
    } else {
        std::env::var_os("FLATPAK_XDG_CONFIG_HOME")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(config_dir)
            .join("zed/settings.json")
    }
}

fn cline_file() -> PathBuf {
    if let Some(p) = std::env::var_os("CLINE_MCP_SETTINGS_PATH").filter(|v| !v.is_empty()) {
        return PathBuf::from(p);
    }
    let cline = env_dir("CLINE_DIR", ".cline");
    let data = std::env::var_os("CLINE_DATA_DIR")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| cline.join("data"))
        .join("settings/cline_mcp_settings.json");
    let vscode = app_support_dir()
        .join("Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json");
    first_existing(vec![data, vscode])
}

pub const AGENTS: &[Agent] = &[
    Agent {
        id: "claude",
        name: "Claude Code",
        file: || {
            std::env::var_os("CLAUDE_CONFIG_DIR")
                .filter(|v| !v.is_empty())
                .map(PathBuf::from)
                .unwrap_or_else(home)
                .join(".claude.json")
        },
        bins: &["claude"],
        dirs: &[".claude"],
        apps: &[],
        format: Format::Json,
        key: &["mcpServers", "openbelt"],
        entry: |cmd| json!({ "type": "stdio", "command": cmd, "args": ["mcp"] }),
    },
    Agent {
        id: "codex",
        name: "Codex",
        file: || env_dir("CODEX_HOME", ".codex").join("config.toml"),
        bins: &["codex"],
        dirs: &[".codex"],
        apps: &["Codex"],
        format: Format::Toml,
        key: &["mcp_servers", "openbelt"],
        entry: |cmd| json!({ "command": cmd, "args": ["mcp"] }),
    },
    Agent {
        id: "opencode",
        name: "OpenCode",
        file: opencode_file,
        bins: &["opencode"],
        dirs: &[".config/opencode"],
        apps: &["OpenCode"],
        format: Format::Json,
        // OpenCode 2 lists servers under mcp.servers; 1 put them straight under mcp (key()).
        key: &["mcp", "servers", "openbelt"],
        entry: opencode_entry,
    },
    Agent {
        id: "cursor",
        name: "Cursor",
        file: || home().join(".cursor/mcp.json"),
        bins: &["cursor-agent", "cursor"],
        dirs: &[".cursor"],
        apps: &["Cursor"],
        format: Format::Json,
        key: &["mcpServers", "openbelt"],
        entry: |cmd| json!({ "command": cmd, "args": ["mcp"] }),
    },
    Agent {
        id: "vscode",
        name: "VS Code",
        file: || app_support_dir().join("Code/User/mcp.json"),
        bins: &["code"],
        dirs: &[],
        apps: &["Visual Studio Code"],
        format: Format::Json,
        key: &["servers", "openbelt"],
        entry: |cmd| json!({ "type": "stdio", "command": cmd, "args": ["mcp"] }),
    },
    Agent {
        id: "claude-desktop",
        name: "Claude Desktop",
        file: || app_support_dir().join("Claude/claude_desktop_config.json"),
        bins: &["claude-desktop"],
        dirs: &[],
        apps: &["Claude"],
        format: Format::Json,
        key: &["mcpServers", "openbelt"],
        entry: |cmd| json!({ "command": cmd, "args": ["mcp"] }),
    },
    Agent {
        id: "windsurf",
        name: "Windsurf",
        file: windsurf_file,
        bins: &["windsurf"],
        dirs: &[".codeium/windsurf"],
        apps: &["Windsurf"],
        format: Format::Json,
        key: &["mcpServers", "openbelt"],
        entry: |cmd| json!({ "command": cmd, "args": ["mcp"] }),
    },
    Agent {
        id: "gemini",
        name: "Gemini CLI",
        file: || env_dir("GEMINI_CLI_HOME", "").join(".gemini/settings.json"),
        bins: &["gemini"],
        dirs: &[".gemini"],
        apps: &[],
        format: Format::Json,
        key: &["mcpServers", "openbelt"],
        entry: |cmd| json!({ "command": cmd, "args": ["mcp"] }),
    },
    Agent {
        id: "zed",
        name: "Zed",
        file: zed_file,
        bins: &["zed"],
        dirs: &[".config/zed"],
        apps: &["Zed"],
        format: Format::Json,
        key: &["context_servers", "openbelt"],
        entry: |cmd| json!({ "command": cmd, "args": ["mcp"] }),
    },
    Agent {
        id: "amp",
        name: "Amp",
        file: || {
            first_existing(vec![
                home().join(".config/amp/settings.json"),
                home().join(".config/amp/settings.jsonc"),
            ])
        },
        bins: &["amp"],
        dirs: &[".config/amp"],
        apps: &[],
        format: Format::Json,
        key: &["amp.mcpServers", "openbelt"],
        entry: |cmd| json!({ "command": cmd, "args": ["mcp"] }),
    },
    Agent {
        id: "antigravity",
        name: "Antigravity",
        file: || home().join(".gemini/config/mcp_config.json"),
        bins: &["agy"],
        dirs: &[".gemini/antigravity", ".gemini/antigravity-cli"],
        apps: &["Antigravity"],
        format: Format::Json,
        key: &["mcpServers", "openbelt"],
        entry: |cmd| json!({ "command": cmd, "args": ["mcp"] }),
    },
    Agent {
        id: "cline",
        name: "Cline",
        file: cline_file,
        bins: &["cline"],
        dirs: &[".cline"],
        apps: &[],
        format: Format::Json,
        key: &["mcpServers", "openbelt"],
        entry: |cmd| json!({ "command": cmd, "args": ["mcp"] }),
    },
    Agent {
        id: "copilot",
        name: "GitHub Copilot CLI",
        file: || env_dir("COPILOT_HOME", ".copilot").join("mcp-config.json"),
        bins: &["copilot"],
        dirs: &[".copilot"],
        apps: &[],
        format: Format::Json,
        key: &["mcpServers", "openbelt"],
        entry: |cmd| json!({ "type": "local", "command": cmd, "args": ["mcp"], "tools": ["*"] }),
    },
    Agent {
        id: "pi",
        name: "pi",
        file: || env_dir("PI_CODING_AGENT_DIR", ".pi/agent").join("mcp.json"),
        bins: &["pi"],
        dirs: &[".pi"],
        apps: &[],
        format: Format::Json,
        key: &["mcpServers", "openbelt"],
        entry: |cmd| json!({ "command": cmd, "args": ["mcp"] }),
    },
];

const ALIASES: &[(&str, &str)] = &[
    ("claude-code", "claude"),
    ("gemini-cli", "gemini"),
    ("vs-code", "vscode"),
    ("copilot-cli", "copilot"),
    ("github-copilot", "copilot"),
    ("antigravity-cli", "antigravity"),
    ("claudedesktop", "claude-desktop"),
];

pub fn find(id: &str) -> Option<&'static Agent> {
    let lower = id.trim().to_ascii_lowercase();
    let canonical = ALIASES
        .iter()
        .find(|(alias, _)| *alias == lower)
        .map(|(_, target)| *target)
        .unwrap_or(lower.as_str());
    AGENTS
        .iter()
        .find(|a| a.id == canonical || a.name.eq_ignore_ascii_case(canonical))
}

#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    Added,
    Updated,
    Unchanged,
    Removed,
    Conflict,
}

impl Outcome {
    pub fn word(&self) -> &'static str {
        match self {
            Outcome::Added => "added",
            Outcome::Updated => "updated",
            Outcome::Unchanged => "unchanged",
            Outcome::Removed => "removed",
            Outcome::Conflict => "conflict",
        }
    }
}

/// The command line an MCP server entry runs: `command` as an array, or `command` plus `args`.
fn command_line(server: &Value) -> Vec<String> {
    let strings = |v: &Value| {
        v.as_array()
            .map(|a| {
                a.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default()
    };
    match server.get("command") {
        Some(Value::Array(_)) => strings(&server["command"]),
        Some(Value::String(command)) => std::iter::once(command.clone())
            .chain(strings(server.get("args").unwrap_or(&Value::Null)))
            .collect(),
        _ => Vec::new(),
    }
}

/// Whether a server entry runs an `openbelt mcp` server that OpenBelt wrote.
pub fn owned(server: &Value) -> bool {
    let line = command_line(server);
    if line.len() < 2 || line.last().map(String::as_str) != Some("mcp") {
        return false;
    }
    let program = &line[line.len() - 2];
    let name = Path::new(program)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    name == "openbelt" || name == "openbelt.exe" || name.starts_with("openbelt-")
}

/// Overlays OpenBelt's fields onto an existing owned entry so user-added keys (like `env`) stay.
fn merge_entry(existing: &Value, expected: &Value) -> Value {
    let mut server = existing
        .as_object()
        .cloned()
        .map(Value::Object)
        .unwrap_or_else(|| json!({}));
    for (k, v) in expected.as_object().into_iter().flatten() {
        if let (Some(Value::Object(cur)), Value::Object(add)) = (server.get_mut(k), v) {
            cur.extend(add.clone());
        } else {
            server[k] = v.clone();
        }
    }
    if expected.get("args").is_none()
        && let Some(obj) = server.as_object_mut()
    {
        obj.remove("args");
    }
    server
}

fn has_macos_app(name: &str) -> bool {
    cfg!(target_os = "macos")
        && [PathBuf::from("/Applications"), home().join("Applications")]
            .iter()
            .any(|d| d.join(format!("{name}.app")).exists())
}

impl Agent {
    pub fn file(&self) -> PathBuf {
        (self.file)()
    }

    fn key(&self) -> &'static [&'static str] {
        if self.id == "opencode" && opencode_1() {
            &["mcp", "openbelt"]
        } else {
            self.key
        }
    }

    /// On this machine: its command is on PATH, its macOS app exists, or its config/folder exists.
    pub fn installed(&self) -> bool {
        let file = self.file();
        self.bins.iter().any(|b| on_path(b))
            || self.apps.iter().any(|a| has_macos_app(a))
            || file.exists()
            || self.dirs.iter().any(|d| home().join(d).exists())
            || (self.id == "vscode" && file.parent().is_some_and(Path::exists))
    }

    /// Whether its file already starts an OpenBelt-owned MCP server.
    pub fn configured(&self) -> bool {
        self.current().is_some_and(|v| owned(&v))
    }

    fn current(&self) -> Option<Value> {
        let text = fs::read_to_string(self.file()).ok()?;
        let body = text.strip_prefix(BOM).unwrap_or(&text);
        let root: Value = match self.format {
            Format::Json => {
                jsonc_parser::parse_to_serde_value::<Value>(body, &Default::default()).ok()?
            }
            Format::Toml => toml_to_json(
                &body
                    .parse::<toml_edit::DocumentMut>()
                    .ok()?
                    .as_item()
                    .clone(),
            ),
        };
        self.key().iter().try_fold(root, |v, k| v.get(k).cloned())
    }

    /// Adds OpenBelt (`command mcp`) to the agent's file, preserving comments and user keys.
    /// Leaves foreign servers named `openbelt` untouched (`Outcome::Conflict`).
    pub fn configure(&self, command: &str) -> Result<Outcome, String> {
        let file = self.file();
        let expected = (self.entry)(command);
        let key = self.key();
        let before_entry = self.current();
        if let Some(existing) = &before_entry {
            if !owned(existing) {
                return Ok(Outcome::Conflict);
            }
            let merged = merge_entry(existing, &expected);
            if &merged == existing {
                return Ok(Outcome::Unchanged);
            }
        }
        let target_entry = match &before_entry {
            Some(existing) => merge_entry(existing, &expected),
            None => expected,
        };
        let existed = file.is_file() || fs::symlink_metadata(&file).is_ok();
        let text = if existed {
            fs::read_to_string(&file)
                .map_err(|e| format!("can't read {}: {e}; left as it is", file.display()))?
        } else {
            String::new()
        };
        let after = match self.format {
            Format::Json => edit_json(&text, key, Some(&target_entry), &file)?,
            Format::Toml => edit_toml(&text, key, Some(&target_entry), &file)?,
        };
        write_config(&file, existed.then_some(text.as_str()), &after)?;
        Ok(if before_entry.is_some() {
            Outcome::Updated
        } else {
            Outcome::Added
        })
    }

    /// Removes an OpenBelt-owned server entry from the agent's file; foreign entries stay untouched.
    pub fn remove(&self) -> Result<Outcome, String> {
        let file = self.file();
        if !file.is_file() && fs::symlink_metadata(&file).is_err() {
            return Ok(Outcome::Unchanged);
        }
        let Some(existing) = self.current() else {
            return Ok(Outcome::Unchanged);
        };
        if !owned(&existing) {
            return Ok(Outcome::Conflict);
        }
        let text = fs::read_to_string(&file)
            .map_err(|e| format!("can't read {}: {e}; left as it is", file.display()))?;
        let key = self.key();
        let after = match self.format {
            Format::Json => edit_json(&text, key, None, &file)?,
            Format::Toml => edit_toml(&text, key, None, &file)?,
        };
        write_config(&file, Some(text.as_str()), &after)?;
        Ok(Outcome::Removed)
    }
}

fn edit_json(
    text: &str,
    key: &[&str],
    value: Option<&Value>,
    file: &Path,
) -> Result<String, String> {
    let (has_bom, body) = match text.strip_prefix(BOM) {
        Some(rest) => (true, rest),
        None => (false, text),
    };
    let source = if body.trim().is_empty() { "{}\n" } else { body };
    let root = CstRootNode::parse(source, &Default::default())
        .map_err(|e| format!("{} isn't valid JSON ({e}); left as it is", file.display()))?;
    let Some(last) = key.last() else {
        return Ok(text.to_string());
    };
    match value {
        Some(entry) => {
            let mut obj = root.object_value_or_set();
            for k in &key[..key.len() - 1] {
                obj = obj.object_value_or_set(k);
            }
            match obj.get(last) {
                Some(prop) => prop.set_value(cst(entry)),
                None => {
                    obj.append(last, cst(entry));
                }
            }
        }
        None => {
            let Some(mut obj) = root.object_value() else {
                return Ok(text.to_string());
            };
            for k in &key[..key.len() - 1] {
                let Some(next) = obj.get(k).and_then(|p| p.object_value()) else {
                    return Ok(text.to_string());
                };
                obj = next;
            }
            if let Some(prop) = obj.get(last) {
                prop.remove();
            }
        }
    }
    let rendered = root.to_string();
    Ok(if has_bom {
        format!("{BOM}{rendered}")
    } else {
        rendered
    })
}

fn json_to_toml(v: &Value) -> toml_edit::Value {
    match v {
        Value::String(s) => s.as_str().into(),
        Value::Bool(b) => (*b).into(),
        Value::Number(n) => n
            .as_i64()
            .map_or_else(|| n.as_f64().unwrap_or_default().into(), Into::into),
        Value::Array(a) => toml_edit::Value::Array(a.iter().map(json_to_toml).collect()),
        Value::Object(o) => {
            let mut t = toml_edit::InlineTable::new();
            for (k, val) in o {
                t.insert(k, json_to_toml(val));
            }
            toml_edit::Value::InlineTable(t)
        }
        Value::Null => "".into(),
    }
}

fn fill_toml_table(table: &mut toml_edit::Table, entry: &Value) {
    for (k, v) in entry.as_object().into_iter().flatten() {
        match v {
            Value::Object(entries) => {
                let mut section = table
                    .get(k)
                    .and_then(toml_edit::Item::as_table)
                    .cloned()
                    .unwrap_or_else(toml_edit::Table::new);
                for (ek, ev) in entries {
                    section.insert(ek, toml_edit::Item::Value(json_to_toml(ev)));
                }
                table.insert(k, toml_edit::Item::Table(section));
            }
            _ => {
                table.insert(k, toml_edit::Item::Value(json_to_toml(v)));
            }
        }
    }
}

fn edit_toml(
    text: &str,
    key: &[&str],
    value: Option<&Value>,
    file: &Path,
) -> Result<String, String> {
    let mut doc: toml_edit::DocumentMut = text
        .parse()
        .map_err(|e| format!("{} isn't valid TOML ({e}); left as it is", file.display()))?;
    match value {
        Some(entry) => {
            if !doc.contains_key(key[0]) {
                let mut t = toml_edit::Table::new();
                t.set_implicit(true);
                doc.insert(key[0], toml_edit::Item::Table(t));
            }
            let servers = &mut doc[key[0]];
            match servers {
                toml_edit::Item::Table(servers) => match servers.get_mut(key[1]) {
                    Some(toml_edit::Item::Table(table)) => fill_toml_table(table, entry),
                    _ => {
                        let mut table = toml_edit::Table::new();
                        fill_toml_table(&mut table, entry);
                        servers.insert(key[1], toml_edit::Item::Table(table));
                    }
                },
                toml_edit::Item::Value(toml_edit::Value::InlineTable(servers)) => {
                    servers.insert(key[1], json_to_toml(entry));
                }
                _ => {
                    return Err(format!(
                        "{}: {} isn't a TOML table; left as it is",
                        file.display(),
                        key[0]
                    ));
                }
            }
        }
        None => {
            if let Some(servers) = doc.get_mut(key[0]).and_then(|s| s.as_table_like_mut()) {
                servers.remove(key[1]);
            }
        }
    }
    Ok(doc.to_string())
}

/// Writes an agent config atomically, following symlinks so dotfiles links stay symlinks,
/// preserving file permissions, and aborting if the file changed while we edited it.
fn write_config(file: &Path, expected_before: Option<&str>, after: &str) -> Result<(), String> {
    if let Some(before) = expected_before
        && fs::read_to_string(file).ok().as_deref() != Some(before)
    {
        return Err(format!(
            "{} changed while openbelt was editing it; try again",
            file.display()
        ));
    }
    let link = fs::symlink_metadata(file)
        .ok()
        .filter(|meta| meta.file_type().is_symlink());
    let target = match &link {
        Some(_) => match fs::canonicalize(file) {
            Ok(target) => target,
            Err(_) => {
                let missing = fs::read_link(file).unwrap_or_default();
                return Err(format!(
                    "{} is a link to {}, which doesn't exist; create it there, then run install again",
                    file.display(),
                    missing.display()
                ));
            }
        },
        None => file.to_path_buf(),
    };
    let dir = target
        .parent()
        .ok_or_else(|| format!("invalid path {}", target.display()))?;
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("config");
    let tmp = dir.join(format!(".{name}.{}.tmp", std::process::id()));
    let write_res = (|| -> Result<(), String> {
        fs::write(&tmp, after).map_err(|e| format!("can't write {}: {e}", target.display()))?;
        if let Ok(meta) = fs::metadata(&target) {
            let _ = fs::set_permissions(&tmp, meta.permissions());
        }
        #[cfg(windows)]
        if target.exists() {
            let _ = fs::remove_file(&target);
        }
        fs::rename(&tmp, &target).map_err(|e| format!("can't write {}: {e}", target.display()))
    })();
    if let Err(e) = write_res {
        let _ = fs::remove_file(&tmp);
        return Err(if link.is_some() {
            format!(
                "{} is a link to {}, which can't be written ({e})",
                file.display(),
                target.display()
            )
        } else {
            e
        });
    }
    Ok(())
}

fn cst(v: &Value) -> CstInputValue {
    match v {
        Value::Null => CstInputValue::Null,
        Value::Bool(b) => CstInputValue::Bool(*b),
        Value::Number(n) => CstInputValue::Number(n.to_string()),
        Value::String(s) => CstInputValue::String(s.clone()),
        Value::Array(a) => CstInputValue::Array(a.iter().map(cst).collect()),
        Value::Object(o) => {
            CstInputValue::Object(o.iter().map(|(k, v)| (k.clone(), cst(v))).collect())
        }
    }
}

fn toml_to_json(item: &toml_edit::Item) -> Value {
    match item {
        toml_edit::Item::Table(t) => Value::Object(
            t.iter()
                .map(|(k, v)| (k.to_string(), toml_to_json(v)))
                .collect(),
        ),
        toml_edit::Item::Value(v) => match v {
            toml_edit::Value::String(s) => Value::String(s.value().clone()),
            toml_edit::Value::Integer(i) => json!(i.value()),
            toml_edit::Value::Float(f) => json!(f.value()),
            toml_edit::Value::Boolean(b) => json!(b.value()),
            toml_edit::Value::Array(a) => Value::Array(
                a.iter()
                    .map(|v| toml_to_json(&toml_edit::Item::Value(v.clone())))
                    .collect(),
            ),
            toml_edit::Value::InlineTable(t) => Value::Object(
                t.iter()
                    .map(|(k, v)| {
                        (
                            k.to_string(),
                            toml_to_json(&toml_edit::Item::Value(v.clone())),
                        )
                    })
                    .collect(),
            ),
            toml_edit::Value::Datetime(d) => Value::String(d.to_string()),
        },
        _ => Value::Null,
    }
}

/// Whether the OpenCode here is a 1.x (`opencode --version` says 1.4.2, or v2.2.6 for a 2).
fn opencode_1() -> bool {
    std::process::Command::new("opencode")
        .arg("--version")
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .is_some_and(|v| v.trim().trim_start_matches('v').starts_with("1."))
}

pub fn on_path(bin: &str) -> bool {
    std::env::var_os("PATH").is_some_and(|p| {
        std::env::split_paths(&p)
            .any(|d| d.join(bin).is_file() || d.join(format!("{bin}.exe")).is_file())
    })
}

/// Every `openbelt` on PATH whose canonical path differs from `current`, in PATH order, and whether it shadows `current`.
pub fn other_binaries(current: &Path) -> Vec<(PathBuf, bool)> {
    let canonical = |p: &Path| fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    let mine = canonical(current);
    let names: &[&str] = if cfg!(windows) {
        &["openbelt.exe", "openbelt.cmd"]
    } else {
        &["openbelt"]
    };
    let mut seen_mine = false;
    let mut found: Vec<(PathBuf, bool)> = Vec::new();
    for dir in std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()) {
        for name in names {
            let file = dir.join(name);
            let temporary = file
                .to_string_lossy()
                .replace('\\', "/")
                .contains("node_modules/.bin");
            if !file.is_file() || temporary {
                continue;
            }
            if canonical(&file) == mine || file == current {
                seen_mine = true;
            } else if !found.iter().any(|(f, _)| canonical(f) == canonical(&file)) {
                found.push((file, !seen_mine));
            }
        }
    }
    found
}

/// The agent this command runs inside, from its environment.
pub fn calling() -> Option<&'static str> {
    let var = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty());
    let is = |k: &str, v: &str| var(k).as_deref() == Some(v);
    if is("CLAUDECODE", "1") || var("CLAUDE_CODE_ENTRYPOINT").is_some() {
        return Some("claude");
    }
    if var("CODEX_THREAD_ID").is_some() {
        return Some("codex");
    }
    if var("CURSOR_AGENT").is_some() {
        return Some("cursor");
    }
    if is("AI_AGENT", "github_copilot_vscode_agent")
        || (is("COPILOT_AGENT", "1") && is("TERM_PROGRAM", "vscode"))
    {
        return Some("vscode");
    }
    if is("GEMINI_CLI", "1") {
        return Some("gemini");
    }
    if var("AMP_CURRENT_THREAD_ID").is_some() {
        return Some("amp");
    }
    if is("COPILOT_CLI", "1") {
        return Some("copilot");
    }
    if let Some(named) = var("AI_AGENT")
        .and_then(|a| find(a.split('@').next().unwrap_or_default()).map(|agent| agent.id))
        .or_else(|| var("AGENT").and_then(|a| find(&a).map(|agent| agent.id)))
    {
        return Some(named);
    }
    if is("OPENCODE", "1") || var("OPENCODE_SESSION_ID").is_some() {
        return Some("opencode");
    }
    if var("PI_SESSION_ID").is_some() {
        return Some("pi");
    }
    None
}
