//! The sign-in: a workspace's URL and either an API token or OAuth tokens (OpenBelt's own sign-in for
//! agents, with a device code: a client registered once, a link and a code the person approves in
//! any browser, on this machine or another, while the CLI asks for the tokens). Kept in
//! `$XDG_CONFIG_HOME/openbelt/credentials.json` (else `~/.config`), readable by you alone: agents start
//! `openbelt mcp` with only HOME set, so the file is found from HOME too. A sign-in started for an agent and not
//! finished yet (`openbelt install -y`, then `openbelt login --wait`) waits in `pending.json` beside it.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs,
    path::PathBuf,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

#[derive(Serialize, Deserialize, Clone)]
pub struct Credentials {
    /// The workspace's origin, `https://acme.openbelt.app`.
    pub url: String,
    #[serde(flatten)]
    pub how: How,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum How {
    Token {
        token: String,
    },
    Oauth {
        client_id: String,
        token_endpoint: String,
        access_token: String,
        refresh_token: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expires_at: Option<u64>,
    },
}

impl Credentials {
    pub fn bearer(&self) -> &str {
        match &self.how {
            How::Token { token } => token,
            How::Oauth { access_token, .. } => access_token,
        }
    }

    pub fn can_refresh(&self) -> bool {
        matches!(
            &self.how,
            How::Oauth {
                refresh_token: Some(_),
                ..
            }
        )
    }

    pub fn describe(&self) -> &'static str {
        match self.how {
            How::Token { .. } => "an API token",
            How::Oauth { .. } => "signed in with the browser",
        }
    }
}

pub fn file() -> PathBuf {
    let config = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| home().join(".config"));
    config.join("openbelt").join("credentials.json")
}

pub fn home() -> PathBuf {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_default()
}

pub fn load() -> Option<Credentials> {
    serde_json::from_str(&fs::read_to_string(file()).ok()?).ok()
}

pub fn save(c: &Credentials) -> Result<(), String> {
    write_private(&file(), &serde_json::to_string_pretty(c).unwrap())
}

fn create_private_dir(dir: &std::path::Path) -> Result<(), String> {
    let existed = dir.exists();
    fs::create_dir_all(dir).map_err(|e| format!("can't create {}: {e}", dir.display()))?;
    #[cfg(unix)]
    if !existed {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    }
    #[cfg(not(unix))]
    let _ = existed;
    Ok(())
}

fn rename_replace(from: &std::path::Path, to: &std::path::Path) -> std::io::Result<()> {
    match fs::rename(from, to) {
        Ok(()) => Ok(()),
        #[cfg(windows)]
        Err(_) if to.exists() => {
            let _ = fs::remove_file(to);
            fs::rename(from, to)
        }
        Err(e) => Err(e),
    }
}

/// A file only you can read: it holds a token or a device code. Written atomically (0600 temp file,
/// fsync, rename, dir fsync) so parallel processes or crashes never leave a half-written or
/// world-readable file.
pub(crate) fn write_private(path: &std::path::Path, text: &str) -> Result<(), String> {
    let dir = path
        .parent()
        .ok_or_else(|| format!("invalid path {}", path.display()))?;
    create_private_dir(dir)?;

    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("credentials");
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id();

    let mut chosen = None;
    for attempt in 0u32..32 {
        let candidate = dir.join(format!(".{name}.tmp.{pid}.{nonce}.{attempt}"));
        let mut opts = fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        match opts.open(&candidate) {
            Ok(f) => {
                chosen = Some((candidate, f));
                break;
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("can't create {}: {e}", candidate.display())),
        }
    }
    let (tmp, mut f) =
        chosen.ok_or_else(|| format!("can't create temporary file for {}", path.display()))?;

    let wrote = (|| -> Result<(), String> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            f.set_permissions(fs::Permissions::from_mode(0o600))
                .map_err(|e| format!("can't chmod {}: {e}", tmp.display()))?;
        }
        use std::io::Write;
        f.write_all(text.as_bytes())
            .map_err(|e| format!("can't write {}: {e}", tmp.display()))?;
        f.sync_all()
            .map_err(|e| format!("can't sync {}: {e}", tmp.display()))?;
        Ok(())
    })();

    drop(f);
    if let Err(e) = wrote {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }

    if let Err(e) = rename_replace(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("can't write {}: {e}", path.display()));
    }

    #[cfg(unix)]
    if let Ok(d) = fs::File::open(dir) {
        let _ = d.sync_all();
    }
    Ok(())
}

fn lock_credentials() -> Result<fs::File, String> {
    let lock_path = file().with_file_name("credentials.lock");
    if let Some(dir) = lock_path.parent() {
        create_private_dir(dir)?;
    }
    let mut opts = fs::OpenOptions::new();
    opts.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let f = opts
        .open(&lock_path)
        .map_err(|e| format!("can't open {}: {e}", lock_path.display()))?;
    f.lock()
        .map_err(|e| format!("can't lock {}: {e}", lock_path.display()))?;
    Ok(f)
}

pub fn forget() {
    let _ = fs::remove_file(file());
}

/// A device sign-in started and not finished: what `finish` asks the token endpoint with, and what the person is shown.
#[derive(Serialize, Deserialize)]
pub struct Pending {
    pub url: String,
    client_id: String,
    token_endpoint: String,
    device_code: String,
    /// The code the sign-in page shows, `BCDF-GHJK`.
    pub user_code: String,
    /// The page to approve it at, with the code in it.
    pub link: String,
    /// When the code runs out, in seconds since 1970.
    expires: u64,
    interval: u64,
    /// The agents install was told to set up (`-a codex`, `--all-agents`), for `login --wait` to set up the same.
    #[serde(default)]
    pub agents: Vec<String>,
}

fn pending_file() -> PathBuf {
    file().with_file_name("pending.json")
}

pub fn save_pending(p: &Pending) -> Result<(), String> {
    write_private(&pending_file(), &serde_json::to_string_pretty(p).unwrap())
}

pub fn load_pending() -> Option<Pending> {
    serde_json::from_str(&fs::read_to_string(pending_file()).ok()?).ok()
}

pub fn forget_pending() {
    let _ = fs::remove_file(pending_file());
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn is_loopback_host(host: &str) -> bool {
    let lower = host.to_ascii_lowercase();
    lower == "localhost"
        || (lower.ends_with(".localhost") && lower.len() > ".localhost".len())
        || lower == "127.0.0.1"
        || lower == "[::1]"
}

/// Checks that an auth or MCP URL uses https:// (or http:// for localhost / loopback only)
/// and carries no embedded userinfo.
pub fn validate_auth_url(url: &str) -> Result<(), String> {
    let Some((scheme, rest)) = url.split_once("://") else {
        return Err(format!("{url} isn't an http(s) URL"));
    };
    let scheme = scheme.to_ascii_lowercase();
    if scheme != "https" && scheme != "http" {
        return Err(format!(
            "refusing URL {url}: only https:// (or http:// on localhost) is allowed"
        ));
    }
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty()
        || authority.contains('@')
        || authority
            .chars()
            .any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(format!("{url} has an invalid host"));
    }
    let host = if authority.starts_with('[') {
        let Some(end) = authority.find(']') else {
            return Err(format!("{url} has an invalid IPv6 host"));
        };
        &authority[..=end]
    } else {
        authority.split(':').next().unwrap_or("")
    };
    if host.is_empty() {
        return Err(format!("{url} has no host"));
    }
    if scheme == "http" && !is_loopback_host(host) {
        return Err(format!(
            "refusing insecure URL {url}: use https:// (http:// is only allowed for localhost or loopback)"
        ));
    }
    Ok(())
}

/// Checks that `target` has the exact same scheme and authority (host + port) as `base`.
pub fn same_origin(base: &str, target: &str) -> Result<(), String> {
    validate_auth_url(base)?;
    validate_auth_url(target)?;
    let origin_of = |url: &str| -> Result<(String, String), String> {
        let (scheme, rest) = url
            .split_once("://")
            .ok_or_else(|| format!("{url} isn't an http(s) URL"))?;
        let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
        Ok((scheme.to_ascii_lowercase(), authority.to_ascii_lowercase()))
    };
    let a = origin_of(base)?;
    let b = origin_of(target)?;
    if a != b {
        return Err(format!(
            "refusing secret upload to {target}: must match workspace origin {base}"
        ));
    }
    Ok(())
}

fn validate_endpoint(workspace_origin: &str, url: &str) -> Result<(), String> {
    validate_auth_url(url)?;
    if workspace_origin
        .to_ascii_lowercase()
        .starts_with("https://")
        && url.to_ascii_lowercase().starts_with("http://")
    {
        return Err(format!(
            "refusing insecure OAuth endpoint {url} for {workspace_origin}"
        ));
    }
    Ok(())
}

/// Refuses HTTP 3xx redirects so OAuth/MCP tokens are never silently forwarded elsewhere.
pub fn check_no_redirect(url: &str, res: &ureq::http::Response<ureq::Body>) -> Result<(), String> {
    if res.status().is_redirection() {
        let to = res
            .headers()
            .get("location")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("(no Location header)");
        return Err(format!(
            "refusing to follow redirect from {url} to {to}; check your workspace URL or network"
        ));
    }
    Ok(())
}

/// `https://acme.openbelt.app`, from what someone typed: a host, a URL, or one with /mcp on it.
pub fn origin(typed: &str) -> Result<String, String> {
    let t = typed.trim().trim_end_matches('/');
    let with = if t.contains("://") {
        t.to_string()
    } else {
        let bare_authority = t.split(['/', '?', '#']).next().unwrap_or("");
        let bare_host = if bare_authority.starts_with('[') {
            bare_authority
                .find(']')
                .map(|i| &bare_authority[..=i])
                .unwrap_or(bare_authority)
        } else {
            bare_authority.split(':').next().unwrap_or("")
        };
        if is_loopback_host(bare_host) {
            format!("http://{t}")
        } else {
            format!("https://{t}")
        }
    };
    let Some((scheme, rest)) = with.split_once("://") else {
        return Err(format!(
            "{typed} isn't a workspace's address (like https://acme.openbelt.app)"
        ));
    };
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    if host.is_empty() {
        return Err(format!(
            "{typed} isn't a workspace's address (like https://acme.openbelt.app)"
        ));
    }
    let origin = format!("{}://{host}", scheme.to_ascii_lowercase());
    validate_auth_url(&origin)?;
    Ok(origin)
}

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .http_status_as_error(false)
        .max_redirects(0)
        .timeout_global(Some(Duration::from_secs(30)))
        .build()
        .into()
}

fn get_json(url: &str) -> Result<Value, String> {
    validate_auth_url(url)?;
    let mut res = agent()
        .get(url)
        .call()
        .map_err(|e| format!("can't reach {url}: {e}"))?;
    check_no_redirect(url, &res)?;
    let status = res.status();
    let text = res.body_mut().read_to_string().unwrap_or_default();
    if !status.is_success() {
        return Err(format!(
            "{url} answered {status}: {}",
            text.chars().take(200).collect::<String>()
        ));
    }
    serde_json::from_str(&text)
        .map_err(|_| format!("{url} didn't answer JSON; is it an OpenBelt workspace's address?"))
}

/// An OAuth endpoint's refusal: its error code (`authorization_pending`, `invalid_grant`, ...) and why.
struct Refused {
    error: String,
    why: String,
}

impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.error, self.why)
    }
}

fn post_oauth(url: &str, form: &[(&str, &str)]) -> Result<Value, Refused> {
    let refused = |error: &str, why: String| Refused {
        error: error.into(),
        why,
    };
    validate_auth_url(url).map_err(|why| refused("refused", why))?;
    let mut res = agent()
        .post(url)
        .send_form(form.iter().copied())
        .map_err(|e| refused("unreachable", format!("can't reach {url}: {e}")))?;
    check_no_redirect(url, &res).map_err(|why| refused("refused", why))?;
    let text = res.body_mut().read_to_string().unwrap_or_default();
    let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    if let Some(e) = v.get("error") {
        return Err(refused(
            e.as_str().unwrap_or("refused"),
            v["error_description"].as_str().unwrap_or("").to_string(),
        ));
    }
    if !res.status().is_success() {
        // A 5xx with no OAuth error is the server or its proxy, not an answer: worth asking again.
        let kind = if res.status().is_server_error() {
            "unreachable"
        } else {
            "refused"
        };
        return Err(refused(kind, format!("{url} answered {}", res.status())));
    }
    Ok(v)
}

fn post(url: &str, form: &[(&str, &str)]) -> Result<Value, String> {
    post_oauth(url, form).map_err(|r| r.to_string())
}

const DEVICE_GRANT: &str = "urn:ietf:params:oauth:grant-type:device_code";

/// Signs in with a device code (RFC 8628) and returns the credentials (not yet saved). `show` gets
/// the link to approve it at (the code in it) and the code itself: it opens a browser or prints them.
pub fn sign_in(
    url: &str,
    previous: Option<&Credentials>,
    show: &dyn Fn(&str, &str),
) -> Result<Credentials, String> {
    let p = start(url, previous)?;
    show(&p.link, &p.user_code);
    finish(&p)
}

/// The first half of a device sign-in: the CLI registered (once per workspace) and a code to approve.
pub fn start(url: &str, previous: Option<&Credentials>) -> Result<Pending, String> {
    let meta = get_json(&format!("{url}/.well-known/oauth-authorization-server"))?;
    let endpoint = |k: &str| {
        meta[k].as_str().map(str::to_string).ok_or_else(|| {
            format!("{url} has no {k}; is it an OpenBelt workspace, and up to date?")
        })
    };
    let (device, token_endpoint, register) = (
        endpoint("device_authorization_endpoint")?,
        endpoint("token_endpoint")?,
        endpoint("registration_endpoint")?,
    );
    validate_endpoint(url, &device)?;
    validate_endpoint(url, &token_endpoint)?;
    validate_endpoint(url, &register)?;

    let client_id = match previous.map(|c| &c.how) {
        Some(How::Oauth { client_id, .. }) if previous.unwrap().url == url => client_id.clone(),
        _ => {
            let mut res = agent()
                .post(&register)
                .send_json(serde_json::json!({ "client_name": "OpenBelt CLI", "grant_types": [DEVICE_GRANT, "refresh_token"], "token_endpoint_auth_method": "none" }))
                .map_err(|e| format!("can't reach {register}: {e}"))?;
            check_no_redirect(&register, &res)?;
            let v: Value =
                serde_json::from_str(&res.body_mut().read_to_string().unwrap_or_default())
                    .unwrap_or(Value::Null);
            v["client_id"]
                .as_str()
                .map(str::to_string)
                .ok_or_else(|| format!("{register} didn't register the CLI: {v}"))?
        }
    };

    let started = post(&device, &[("client_id", &client_id)])?;
    let device_code = started["device_code"]
        .as_str()
        .ok_or("the device authorization endpoint gave no device_code")?;
    let link = started["verification_uri_complete"]
        .as_str()
        .or(started["verification_uri"].as_str())
        .ok_or("the device authorization endpoint gave no verification_uri")?;
    Ok(Pending {
        url: url.to_string(),
        client_id,
        token_endpoint,
        device_code: device_code.to_string(),
        user_code: started["user_code"].as_str().unwrap_or("").to_string(),
        link: link.to_string(),
        expires: now() + started["expires_in"].as_u64().unwrap_or(600),
        interval: started["interval"].as_u64().unwrap_or(5).max(1),
        agents: vec![],
    })
}

/// The second half: asks for the tokens until the person approves the code, refuses it, or it runs out.
pub fn finish(p: &Pending) -> Result<Credentials, String> {
    let Pending {
        url,
        client_id,
        token_endpoint,
        device_code,
        ..
    } = p;
    validate_endpoint(url, token_endpoint)?;
    let resource = format!("{url}/mcp");
    let deadline = Instant::now() + Duration::from_secs(p.expires.saturating_sub(now()));
    let mut every = Duration::from_secs(p.interval);
    let t = loop {
        std::thread::sleep(every);
        // Asked once more past the deadline, so an approval in its last seconds still counts.
        let late = Instant::now() > deadline;
        match post_oauth(
            token_endpoint,
            &[
                ("grant_type", DEVICE_GRANT),
                ("device_code", device_code.as_str()),
                ("client_id", client_id.as_str()),
                ("resource", &resource),
            ],
        ) {
            Ok(t) => break t,
            Err(r) if late && (r.error == "authorization_pending" || r.error == "unreachable") => {
                return Err(
                    "nobody approved the sign-in in time: run `openbelt login` again".into(),
                );
            }
            Err(r) if r.error == "authorization_pending" || r.error == "unreachable" => {}
            Err(r) if r.error == "slow_down" => every += Duration::from_secs(5),
            Err(r) if r.error == "access_denied" => {
                return Err(format!("the sign-in didn't finish: {}", r.why));
            }
            Err(r) if r.error == "expired_token" => {
                return Err("the code ran out: run `openbelt login` again".into());
            }
            Err(r) => return Err(r.to_string()),
        }
    };

    Ok(Credentials {
        url: url.to_string(),
        how: How::Oauth {
            client_id: client_id.clone(),
            token_endpoint: token_endpoint.clone(),
            access_token: t["access_token"]
                .as_str()
                .ok_or("the token endpoint gave no access_token")?
                .to_string(),
            refresh_token: t["refresh_token"].as_str().map(str::to_string),
            expires_at: t["expires_in"].as_u64().map(|s| now().saturating_add(s)),
        },
    })
}

/// Whether a refresh adopted newer credentials already saved by another process, or called the
/// token endpoint to mint a new pair.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Refreshed {
    Reloaded,
    Renewed,
}

/// Trades the refresh token for new tokens and saves them, serialized across processes so parallel
/// CLI and `openbelt mcp` sessions share refreshed tokens instead of racing on stale ones.
pub fn refresh(c: &mut Credentials) -> Result<Refreshed, String> {
    let _lock = lock_credentials()?;

    if let Some(disk) = load()
        && disk.url == c.url
        && disk.bearer() != c.bearer()
    {
        let disk_expired = matches!(
            &disk.how,
            How::Oauth {
                expires_at: Some(exp),
                ..
            } if *exp <= now()
        );
        if !disk_expired {
            *c = disk;
            return Ok(Refreshed::Reloaded);
        }
        if disk.can_refresh() {
            *c = disk;
        }
    }

    let workspace = c.url.clone();
    let How::Oauth {
        client_id,
        token_endpoint,
        access_token,
        refresh_token,
        expires_at,
    } = &mut c.how
    else {
        return Err("an API token can't be refreshed".into());
    };
    let Some(refresh) = refresh_token.clone() else {
        return Err("signed out: run `openbelt login`".into());
    };
    validate_endpoint(&workspace, token_endpoint)?;
    let t = post(
        token_endpoint,
        &[
            ("grant_type", "refresh_token"),
            ("refresh_token", &refresh),
            ("client_id", client_id),
        ],
    )
    .map_err(|e| {
        format!("your sign-in ran out and couldn't be renewed ({e}): run `openbelt login`")
    })?;
    *access_token = t["access_token"]
        .as_str()
        .ok_or("the token endpoint gave no access_token")?
        .to_string();
    if let Some(r) = t["refresh_token"].as_str() {
        *refresh_token = Some(r.to_string());
    }
    *expires_at = t["expires_in"].as_u64().map(|s| now().saturating_add(s));
    save(c)?;
    Ok(Refreshed::Renewed)
}

/// Signs the grant out on the server (RFC 7009), best effort.
pub fn revoke(c: &Credentials) {
    if let How::Oauth {
        client_id,
        refresh_token: Some(r),
        ..
    } = &c.how
    {
        let _ = post(
            &format!("{}/_oauth/revoke", c.url),
            &[("token", r), ("client_id", client_id)],
        );
    }
}
