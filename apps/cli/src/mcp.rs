//! OpenBelt's MCP endpoint over HTTP: one session per command, JSON or SSE answers, and the saved
//! sign-in (an API token, or OAuth tokens refreshed once when the server says they've run out).

use crate::auth::{self, Credentials};
use serde_json::{Value, json};

pub const CLIENT: &str = "openbelt-cli";

const PROTOCOL: &str = "2025-06-18";

/// What a request ended in, besides a result.
pub enum Failure {
    /// The server or the network said no; the message says why.
    Error(String),
    /// The sign-in is gone (revoked, or a refresh that failed): `openbelt login` again.
    SignedOut(String),
}

pub struct Session {
    pub credentials: Credentials,
    agent: ureq::Agent,
    session: Option<String>,
    /// The protocol version initialize settled on, sent on every request after it.
    protocol: Option<String>,
    next: u64,
}

fn http_agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .http_status_as_error(false)
        .max_redirects(0)
        .build()
        .into()
}

impl Session {
    /// Opens a session: initialize, then the initialized notification.
    pub fn open(credentials: Credentials) -> Result<Session, Failure> {
        let mut s = Session {
            credentials,
            agent: http_agent(),
            session: None,
            protocol: None,
            next: 0,
        };
        s.request(
            "initialize",
            json!({ "protocolVersion": PROTOCOL, "capabilities": {}, "clientInfo": { "name": CLIENT, "version": env!("CARGO_PKG_VERSION") } }),
        )?;
        s.notify("notifications/initialized");
        Ok(s)
    }

    /// A session the agent opens itself (the bridge passes its initialize on).
    pub fn bridge(credentials: Credentials) -> Session {
        Session {
            credentials,
            agent: http_agent(),
            session: None,
            protocol: None,
            next: 0,
        }
    }

    pub fn clone_for_request(&self) -> Session {
        Session {
            credentials: self.credentials.clone(),
            agent: self.agent.clone(),
            session: self.session.clone(),
            protocol: self.protocol.clone(),
            next: 0,
        }
    }

    /// Keeps what a request learned: the session id and protocol (never its credentials, which
    /// only a renewal under the bridge's lock changes).
    pub fn adopt(&mut self, other: &Session) {
        if other.session.is_some() {
            self.session = other.session.clone();
        }
        if other.protocol.is_some() {
            self.protocol = other.protocol.clone();
        }
    }

    pub fn endpoint(&self) -> String {
        format!("{}/mcp", self.credentials.url)
    }

    /// A JSON-RPC request, its result or why not; one retry after refreshing an OAuth sign-in.
    pub fn request(&mut self, method: &str, params: Value) -> Result<Value, Failure> {
        self.next += 1;
        let body = json!({ "jsonrpc": "2.0", "id": self.next, "method": method, "params": params });
        let answer = match self.post(&body)? {
            Posted::Unauthorized if self.credentials.can_refresh() => {
                let first = auth::refresh(&mut self.credentials).map_err(Failure::SignedOut)?;
                match self.post(&body)? {
                    Posted::Unauthorized if first == auth::Refreshed::Reloaded => {
                        auth::refresh(&mut self.credentials).map_err(Failure::SignedOut)?;
                        match self.post(&body)? {
                            Posted::Unauthorized => return Err(signed_out(&self.credentials)),
                            Posted::Answer(v) => v,
                        }
                    }
                    Posted::Unauthorized => return Err(signed_out(&self.credentials)),
                    Posted::Answer(v) => v,
                }
            }
            Posted::Unauthorized => return Err(signed_out(&self.credentials)),
            Posted::Answer(v) => v,
        };
        match answer.get("error") {
            Some(e) => Err(Failure::Error(
                e["message"]
                    .as_str()
                    .unwrap_or("the server refused")
                    .to_string(),
            )),
            None => Ok(answer["result"].clone()),
        }
    }

    pub fn notify(&self, method: &str) {
        // Drain the body so ureq returns the keep-alive connection to its pool.
        if let Ok(mut res) = self.send(&json!({ "jsonrpc": "2.0", "method": method })) {
            let _ = res.body_mut().read_to_vec();
        }
    }

    /// Sends one JSON-RPC message as it is (the stdio bridge), streaming SSE events as they
    /// arrive so long-lived requests like `events/stream` deliver notifications immediately.
    /// Returns Ok(false) when the server refused the sign-in (401) so the bridge can renew once.
    pub fn forward_stream<F>(&mut self, message: &Value, mut emit: F) -> Result<bool, Failure>
    where
        F: FnMut(&Value) -> bool,
    {
        let mut res = self.send(message).map_err(Failure::Error)?;
        if res.status() == 401 {
            return Ok(false);
        }
        self.remember(&res);
        let is_sse = res
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|ct| ct.to_ascii_lowercase().contains("text/event-stream"));
        if is_sse {
            use std::io::BufRead;
            let mut reader = std::io::BufReader::new(res.body_mut().as_reader());
            let mut line = String::new();
            let mut data = String::new();
            loop {
                line.clear();
                let n = reader
                    .read_line(&mut line)
                    .map_err(|e| Failure::Error(e.to_string()))?;
                if n == 0 {
                    if !data.is_empty()
                        && let Ok(v) = serde_json::from_str::<Value>(&data)
                    {
                        self.learn_one(&v);
                        emit(&v);
                    }
                    break;
                }
                let trimmed = line.trim_end_matches(['\r', '\n']);
                if let Some(d) = trimmed.strip_prefix("data:") {
                    data.push_str(d.trim_start());
                } else if trimmed.is_empty() && !data.is_empty() {
                    let keep = match serde_json::from_str::<Value>(&data) {
                        Ok(v) => {
                            self.learn_one(&v);
                            emit(&v)
                        }
                        Err(_) => true,
                    };
                    data.clear();
                    if !keep {
                        break;
                    }
                }
            }
            return Ok(true);
        }
        let text = res
            .body_mut()
            .read_to_string()
            .map_err(|e| Failure::Error(e.to_string()))?;
        let list = messages(&text);
        self.learn(&list);
        for m in &list {
            if !emit(m) {
                break;
            }
        }
        Ok(true)
    }

    fn post(&mut self, body: &Value) -> Result<Posted, Failure> {
        let mut res = self.send(body).map_err(Failure::Error)?;
        if res.status() == 401 {
            return Ok(Posted::Unauthorized);
        }
        self.remember(&res);
        let status = res.status();
        let text = res
            .body_mut()
            .read_to_string()
            .map_err(|e| Failure::Error(e.to_string()))?;
        let id = body.get("id");
        let list = messages(&text);
        self.learn(&list);
        list.into_iter()
            .find(|m| m.get("id") == id)
            .map(Posted::Answer)
            .ok_or_else(|| {
                Failure::Error(format!(
                    "{} answered {status}: {}",
                    self.endpoint(),
                    text.chars().take(300).collect::<String>()
                ))
            })
    }

    fn send(&self, body: &Value) -> Result<ureq::http::Response<ureq::Body>, String> {
        let endpoint = self.endpoint();
        auth::validate_auth_url(&endpoint)?;
        let mut req = self
            .agent
            .post(&endpoint)
            .header("content-type", "application/json")
            .header("accept", "application/json, text/event-stream")
            .header(
                "authorization",
                &format!("Bearer {}", self.credentials.bearer()),
            );
        let is_2026 = self.protocol.as_deref() == Some("2026-07-28")
            || body["method"].as_str() == Some("server/discover");
        if !is_2026 && let Some(s) = &self.session {
            req = req.header("mcp-session-id", s);
        }
        if is_2026 {
            req = req.header("mcp-protocol-version", "2026-07-28");
            if let Some(m) = body["method"].as_str() {
                req = req.header("mcp-method", m);
            }
            if let Some(name) = Self::routing_name(body) {
                req = req.header("mcp-name", Self::routing_header(name));
            }
        } else if let Some(p) = &self.protocol {
            req = req.header("mcp-protocol-version", p);
        }
        if let Some(a) = crate::agent_name() {
            req = req.header("openbelt-agent", a);
        }
        let res = req
            .send_json(body)
            .map_err(|e| format!("can't reach {}: {e}", self.credentials.url))?;
        auth::check_no_redirect(&endpoint, &res)?;
        Ok(res)
    }

    /// The parameter a stateless request routes on (`mcp-name`), for the methods that carry one.
    fn routing_name(body: &Value) -> Option<&str> {
        let key = match body["method"].as_str()? {
            "tools/call" | "prompts/get" => "name",
            "resources/read" => "uri",
            _ => return None,
        };
        body["params"][key].as_str()
    }

    /// A value safe for `mcp-name`: as-is when printable ASCII, else base64 in the sentinels.
    fn routing_header(value: &str) -> String {
        if value.bytes().all(|b| (b' '..=b'~').contains(&b)) {
            return value.to_string();
        }
        use base64::Engine;
        format!(
            "=?base64?{}?=",
            base64::engine::general_purpose::STANDARD.encode(value)
        )
    }

    /// An initialize or server/discover answer says which protocol version the session speaks.
    fn learn_one(&mut self, m: &Value) {
        if let Some(p) = m["result"]["protocolVersion"].as_str() {
            self.protocol = Some(p.to_string());
        } else if let Some(versions) = m["result"]["supportedVersions"].as_array()
            && versions.iter().any(|v| v.as_str() == Some("2026-07-28"))
        {
            self.protocol = Some("2026-07-28".to_string());
        }
    }

    fn learn(&mut self, answers: &[Value]) {
        for m in answers {
            self.learn_one(m);
        }
    }

    fn remember(&mut self, res: &ureq::http::Response<ureq::Body>) {
        if let Some(s) = res
            .headers()
            .get("mcp-session-id")
            .and_then(|v| v.to_str().ok())
        {
            self.session = Some(s.to_string());
        }
    }

    /// Calls a tool: its structured result (else its text, as JSON when it is), or the refusal. A
    /// terminal can't show an image, so each one goes to a file and the result names its path.
    pub fn call(&mut self, tool: &str, arguments: Value) -> Result<Value, Failure> {
        self.call_with_output(tool, arguments, None)
    }

    pub fn call_with_output(
        &mut self,
        tool: &str,
        arguments: Value,
        output: Option<&std::path::Path>,
    ) -> Result<Value, Failure> {
        let r = self.request(
            "tools/call",
            json!({ "name": tool, "arguments": arguments }),
        )?;
        let text = r["content"]
            .as_array()
            .map(|c| {
                c.iter()
                    .filter_map(|p| p["text"].as_str())
                    .collect::<Vec<_>>()
                    .join("\n")
            })
            .unwrap_or_default();
        if r["isError"].as_bool() == Some(true) {
            return Err(Failure::Error(text));
        }
        let mut result = match r.get("structuredContent") {
            Some(v) if !v.is_null() => v.clone(),
            _ => serde_json::from_str(&text).unwrap_or(Value::String(text)),
        };
        let saved = save_images(tool, &r["content"], output)?;
        if let (Value::Object(o), Some(first)) = (&mut result, saved.first()) {
            let key = if tool == "check_app" {
                "screenshot"
            } else {
                "image"
            };
            o.insert(key.into(), Value::String(first.clone()));
            if saved.len() > 1 {
                o.insert(
                    "images".into(),
                    Value::Array(saved.into_iter().map(Value::String).collect()),
                );
            }
        }
        Ok(result)
    }

    /// POST a secret directly to a workspace endpoint over Bearer auth (never through MCP tool
    /// arguments), refreshing an OAuth sign-in once on 401.
    pub fn post_secret(&mut self, path: &str, value: &str) -> Result<Value, Failure> {
        let answer = match self.send_secret(path, value)? {
            Posted::Unauthorized if self.credentials.can_refresh() => {
                let first = auth::refresh(&mut self.credentials).map_err(Failure::SignedOut)?;
                match self.send_secret(path, value)? {
                    Posted::Unauthorized if first == auth::Refreshed::Reloaded => {
                        auth::refresh(&mut self.credentials).map_err(Failure::SignedOut)?;
                        match self.send_secret(path, value)? {
                            Posted::Unauthorized => return Err(signed_out(&self.credentials)),
                            Posted::Answer(v) => v,
                        }
                    }
                    Posted::Unauthorized => return Err(signed_out(&self.credentials)),
                    Posted::Answer(v) => v,
                }
            }
            Posted::Unauthorized => return Err(signed_out(&self.credentials)),
            Posted::Answer(v) => v,
        };
        Ok(answer)
    }

    fn send_secret(&self, path: &str, value: &str) -> Result<Posted, Failure> {
        validate_secret_path(path).map_err(Failure::Error)?;
        let endpoint = format!("{}{}", self.credentials.url, path);
        auth::same_origin(&self.credentials.url, &endpoint).map_err(Failure::Error)?;
        let mut req = self
            .agent
            .post(&endpoint)
            .header("content-type", "text/plain; charset=utf-8")
            .header(
                "authorization",
                &format!("Bearer {}", self.credentials.bearer()),
            );
        if let Some(a) = crate::agent_name() {
            req = req.header("openbelt-agent", a);
        }
        let mut res = req
            .send(value)
            .map_err(|e| Failure::Error(format!("can't reach {}: {e}", self.credentials.url)))?;
        auth::check_no_redirect(&endpoint, &res).map_err(Failure::Error)?;
        if res.status() == 401 {
            return Ok(Posted::Unauthorized);
        }
        let status = res.status();
        let text = res
            .body_mut()
            .read_to_string()
            .map_err(|e| Failure::Error(e.to_string()))?;
        let parsed = serde_json::from_str::<Value>(&text).unwrap_or_else(|_| Value::String(text));
        if status.as_u16() >= 400 {
            let msg = parsed["error"]
                .as_str()
                .map(str::to_string)
                .unwrap_or_else(|| format!("{endpoint} answered {status}"));
            return Err(Failure::Error(msg));
        }
        Ok(Posted::Answer(parsed))
    }

    /// Pre-upload large non-control deploy files as raw binary blobs to `/_deploy/<app>/blobs/<sha256>`
    /// so `deploy_app` carries compact `{ path, blob }` references instead of base64 JSON.
    /// Gracefully no-ops if the server does not support `/_deploy/<app>/have` (404).
    pub fn preupload_deploy_blobs(
        &mut self,
        app: &str,
        files: &mut [Value],
    ) -> Result<(), Failure> {
        use base64::Engine;
        use sha2::{Digest, Sha256};
        use std::collections::{HashMap, HashSet};

        const DEFAULT_SPILL_BYTES: usize = 64 * 1024;
        const INLINE_PAYLOAD_CAP: usize = 16 * 1024 * 1024;

        let mut candidates: Vec<(usize, String, String, Vec<u8>)> = Vec::new();
        let mut total_inline_bytes: usize = 0;

        for (idx, file) in files.iter().enumerate() {
            let Some(path) = file["path"].as_str() else {
                continue;
            };
            if is_inline_control_path(path) {
                continue;
            }
            let bytes = if let Some(text) = file["content"].as_str() {
                text.as_bytes().to_vec()
            } else if let Some(b64) = file["base64"].as_str() {
                match base64::engine::general_purpose::STANDARD.decode(b64) {
                    Ok(b) => b,
                    Err(_) => continue,
                }
            } else {
                continue;
            };
            if bytes.len() >= DEFAULT_SPILL_BYTES {
                let hash = sha256_hex(&Sha256::digest(&bytes));
                candidates.push((idx, path.to_string(), hash, bytes));
            } else {
                total_inline_bytes += bytes.len();
            }
        }

        // If many small non-control files would exceed the safe inline JSON payload cap, spill the largest ones too.
        if total_inline_bytes > INLINE_PAYLOAD_CAP {
            let mut smalls: Vec<(usize, String, Vec<u8>)> = Vec::new();
            for (idx, file) in files.iter().enumerate() {
                let Some(path) = file["path"].as_str() else {
                    continue;
                };
                if is_inline_control_path(path) {
                    continue;
                }
                let bytes = if let Some(text) = file["content"].as_str() {
                    text.as_bytes().to_vec()
                } else if let Some(b64) = file["base64"].as_str() {
                    match base64::engine::general_purpose::STANDARD.decode(b64) {
                        Ok(b) => b,
                        Err(_) => continue,
                    }
                } else {
                    continue;
                };
                if bytes.len() < DEFAULT_SPILL_BYTES {
                    smalls.push((idx, path.to_string(), bytes));
                }
            }
            smalls.sort_by_key(|a| std::cmp::Reverse(a.2.len()));
            for (idx, path, bytes) in smalls {
                if total_inline_bytes <= INLINE_PAYLOAD_CAP {
                    break;
                }
                total_inline_bytes = total_inline_bytes.saturating_sub(bytes.len());
                let hash = sha256_hex(&Sha256::digest(&bytes));
                candidates.push((idx, path, hash, bytes));
            }
        }

        if candidates.is_empty() {
            return Ok(());
        }

        let mut unique_hashes: Vec<String> = Vec::new();
        let mut seen = HashSet::new();
        let mut bytes_by_hash: HashMap<String, Vec<u8>> = HashMap::new();
        for (_, _, hash, bytes) in &candidates {
            if seen.insert(hash.clone()) {
                unique_hashes.push(hash.clone());
                bytes_by_hash.insert(hash.clone(), bytes.clone());
            }
        }

        let have_url = format!("{}/_deploy/{app}/have", self.credentials.url);
        let mut missing: Vec<String> = Vec::new();
        for chunk in unique_hashes.chunks(5000) {
            let Some(have) = self.deploy_post_json(&have_url, &json!({ "hashes": chunk }))? else {
                return Ok(());
            };
            missing.extend(
                have["missing"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|v| v.as_str().map(str::to_string)),
            );
        }

        if missing.len() <= 1 {
            for hash in missing {
                let Some(bytes) = bytes_by_hash.get(&hash) else {
                    continue;
                };
                let put_url = format!("{}/_deploy/{app}/blobs/{hash}", self.credentials.url);
                self.deploy_put_bytes(&put_url, bytes)?;
            }
        } else {
            let mut retry_sequential: Vec<String> = Vec::new();
            let base_url = self.credentials.url.as_str();
            let bearer = self.credentials.bearer().to_string();
            let agent = self.agent.clone();
            let next_idx = std::sync::atomic::AtomicUsize::new(0);
            let workers = missing.len().min(8);

            let results: Vec<Result<Vec<String>, Failure>> = std::thread::scope(|s| {
                let handles: Vec<_> = (0..workers)
                    .map(|_| {
                        let agent = agent.clone();
                        let bearer = bearer.as_str();
                        let missing = &missing;
                        let bytes_by_hash = &bytes_by_hash;
                        let next_idx = &next_idx;
                        s.spawn(move || {
                            let mut unauthorized = Vec::new();
                            loop {
                                let idx =
                                    next_idx.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                                let Some(hash) = missing.get(idx) else {
                                    break;
                                };
                                let Some(bytes) = bytes_by_hash.get(hash) else {
                                    continue;
                                };
                                let put_url = format!("{base_url}/_deploy/{app}/blobs/{hash}");
                                match deploy_put_bytes_raw(
                                    &agent, base_url, bearer, &put_url, bytes,
                                )? {
                                    DeployPosted::Answer(_) => {}
                                    DeployPosted::Unauthorized => unauthorized.push(hash.clone()),
                                    DeployPosted::Missing => {
                                        return Err(Failure::Error(format!(
                                            "{put_url} answered 404"
                                        )));
                                    }
                                }
                            }
                            Ok(unauthorized)
                        })
                    })
                    .collect();
                handles
                    .into_iter()
                    .map(|h| {
                        h.join().unwrap_or_else(|_| {
                            Err(Failure::Error("upload worker panicked".into()))
                        })
                    })
                    .collect()
            });

            for res in results {
                retry_sequential.extend(res?);
            }

            for hash in retry_sequential {
                let Some(bytes) = bytes_by_hash.get(&hash) else {
                    continue;
                };
                let put_url = format!("{}/_deploy/{app}/blobs/{hash}", self.credentials.url);
                self.deploy_put_bytes(&put_url, bytes)?;
            }
        }

        for (idx, path, hash, _) in candidates {
            files[idx] = json!({ "path": path, "blob": hash });
        }

        Ok(())
    }

    fn deploy_post_json(&mut self, url: &str, body: &Value) -> Result<Option<Value>, Failure> {
        match self.deploy_post_json_once(url, body)? {
            DeployPosted::Missing => Ok(None),
            DeployPosted::Answer(v) => Ok(Some(v)),
            DeployPosted::Unauthorized if self.credentials.can_refresh() => {
                let first = auth::refresh(&mut self.credentials).map_err(Failure::SignedOut)?;
                match self.deploy_post_json_once(url, body)? {
                    DeployPosted::Unauthorized if first == auth::Refreshed::Reloaded => {
                        auth::refresh(&mut self.credentials).map_err(Failure::SignedOut)?;
                        match self.deploy_post_json_once(url, body)? {
                            DeployPosted::Unauthorized => Err(signed_out(&self.credentials)),
                            DeployPosted::Missing => Ok(None),
                            DeployPosted::Answer(v) => Ok(Some(v)),
                        }
                    }
                    DeployPosted::Unauthorized => Err(signed_out(&self.credentials)),
                    DeployPosted::Missing => Ok(None),
                    DeployPosted::Answer(v) => Ok(Some(v)),
                }
            }
            DeployPosted::Unauthorized => Err(signed_out(&self.credentials)),
        }
    }

    fn deploy_post_json_once(&self, url: &str, body: &Value) -> Result<DeployPosted, Failure> {
        auth::validate_auth_url(url).map_err(Failure::Error)?;
        let mut res = self
            .agent
            .post(url)
            .header("content-type", "application/json")
            .header(
                "authorization",
                &format!("Bearer {}", self.credentials.bearer()),
            )
            .send_json(body)
            .map_err(|e| Failure::Error(format!("can't reach {}: {e}", self.credentials.url)))?;
        auth::check_no_redirect(url, &res).map_err(Failure::Error)?;
        let status = res.status().as_u16();
        if status == 401 {
            return Ok(DeployPosted::Unauthorized);
        }
        if status == 404 {
            let _ = res.body_mut().read_to_vec();
            return Ok(DeployPosted::Missing);
        }
        let text = res
            .body_mut()
            .read_to_string()
            .map_err(|e| Failure::Error(e.to_string()))?;
        let parsed = serde_json::from_str::<Value>(&text).unwrap_or_else(|_| Value::String(text));
        if status >= 400 {
            let msg = parsed["error"]
                .as_str()
                .map(str::to_string)
                .unwrap_or_else(|| format!("{url} answered {status}"));
            return Err(Failure::Error(msg));
        }
        Ok(DeployPosted::Answer(parsed))
    }

    fn deploy_put_bytes(&mut self, url: &str, bytes: &[u8]) -> Result<(), Failure> {
        match self.deploy_put_bytes_once(url, bytes)? {
            DeployPosted::Answer(_) => Ok(()),
            DeployPosted::Missing => Err(Failure::Error(format!("{url} answered 404"))),
            DeployPosted::Unauthorized if self.credentials.can_refresh() => {
                let first = auth::refresh(&mut self.credentials).map_err(Failure::SignedOut)?;
                match self.deploy_put_bytes_once(url, bytes)? {
                    DeployPosted::Unauthorized if first == auth::Refreshed::Reloaded => {
                        auth::refresh(&mut self.credentials).map_err(Failure::SignedOut)?;
                        match self.deploy_put_bytes_once(url, bytes)? {
                            DeployPosted::Answer(_) => Ok(()),
                            DeployPosted::Unauthorized => Err(signed_out(&self.credentials)),
                            DeployPosted::Missing => {
                                Err(Failure::Error(format!("{url} answered 404")))
                            }
                        }
                    }
                    DeployPosted::Answer(_) => Ok(()),
                    DeployPosted::Unauthorized => Err(signed_out(&self.credentials)),
                    DeployPosted::Missing => Err(Failure::Error(format!("{url} answered 404"))),
                }
            }
            DeployPosted::Unauthorized => Err(signed_out(&self.credentials)),
        }
    }

    fn deploy_put_bytes_once(&self, url: &str, bytes: &[u8]) -> Result<DeployPosted, Failure> {
        deploy_put_bytes_raw(
            &self.agent,
            &self.credentials.url,
            self.credentials.bearer(),
            url,
            bytes,
        )
    }
}

fn deploy_put_bytes_raw(
    agent: &ureq::Agent,
    base_url: &str,
    bearer: &str,
    url: &str,
    bytes: &[u8],
) -> Result<DeployPosted, Failure> {
    auth::validate_auth_url(url).map_err(Failure::Error)?;
    let mut res = agent
        .put(url)
        .header("content-type", "application/octet-stream")
        .header("authorization", &format!("Bearer {bearer}"))
        .send(bytes)
        .map_err(|e| Failure::Error(format!("can't reach {base_url}: {e}")))?;
    auth::check_no_redirect(url, &res).map_err(Failure::Error)?;
    let status = res.status().as_u16();
    if status == 401 {
        return Ok(DeployPosted::Unauthorized);
    }
    let text = res
        .body_mut()
        .read_to_string()
        .map_err(|e| Failure::Error(e.to_string()))?;
    let parsed = serde_json::from_str::<Value>(&text).unwrap_or_else(|_| Value::String(text));
    if status >= 400 {
        let msg = parsed["error"]
            .as_str()
            .map(str::to_string)
            .unwrap_or_else(|| format!("{url} answered {status}"));
        return Err(Failure::Error(msg));
    }
    Ok(DeployPosted::Answer(parsed))
}

enum DeployPosted {
    Answer(Value),
    Missing,
    Unauthorized,
}

fn is_inline_control_path(path: &str) -> bool {
    if path == "openbelt.json" || path == "manifest.webmanifest" {
        return true;
    }
    if path.starts_with("functions/") || path.starts_with("skills/") {
        return true;
    }
    let lower = path.to_ascii_lowercase();
    lower.ends_with(".html") || lower.ends_with(".htm")
}

fn sha256_hex(digest: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(digest.len() * 2);
    for &b in digest {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

enum Posted {
    Answer(Value),
    Unauthorized,
}

/// Every image in a result, written to `--output` (if given) or `<temp>/openbelt/<tool>-<ms>-<pid>.<type>`.
fn save_images(
    tool: &str,
    content: &Value,
    output: Option<&std::path::Path>,
) -> Result<Vec<String>, Failure> {
    use base64::Engine;
    let images: Vec<&Value> = content
        .as_array()
        .into_iter()
        .flatten()
        .filter(|p| p["type"] == "image")
        .collect();
    if images.is_empty() {
        return Ok(vec![]);
    }
    let ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis());
    let pid = std::process::id();
    let mut paths = Vec::with_capacity(images.len());
    for (idx, image) in images.iter().enumerate() {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(image["data"].as_str().unwrap_or(""))
            .map_err(|e| Failure::Error(format!("{tool} sent an image that isn't base64: {e}")))?;
        let kind = image["mimeType"]
            .as_str()
            .and_then(|m| m.strip_prefix("image/"))
            .filter(|k| k.chars().all(|c| c.is_ascii_alphanumeric()))
            .unwrap_or("bin");
        let path = match output {
            Some(chosen) if idx == 0 => chosen.to_path_buf(),
            Some(chosen) => {
                let stem = chosen
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("image");
                let ext = chosen.extension().and_then(|e| e.to_str()).unwrap_or(kind);
                chosen.with_file_name(format!("{stem}.{idx}.{ext}"))
            }
            None => {
                let dir = std::env::temp_dir().join("openbelt");
                if idx == 0 {
                    dir.join(format!("{tool}-{ms}-{pid}.{kind}"))
                } else {
                    dir.join(format!("{tool}-{ms}-{pid}-{idx}.{kind}"))
                }
            }
        };
        if let Some(dir) = path.parent().filter(|d| !d.as_os_str().is_empty()) {
            std::fs::create_dir_all(dir).map_err(|e| {
                Failure::Error(format!(
                    "can't save {tool}'s image to {}: {e}",
                    path.display()
                ))
            })?;
        }
        std::fs::write(&path, bytes).map_err(|e| {
            Failure::Error(format!(
                "can't save {tool}'s image to {}: {e}",
                path.display()
            ))
        })?;
        paths.push(path.display().to_string());
    }
    Ok(paths)
}

fn push_url_encoded(out: &mut String, val: &str) {
    for b in val.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
}

fn validate_secret_path(path: &str) -> Result<(), String> {
    let base = path.split('?').next().unwrap_or(path);
    if !(base.starts_with("/_me/") || base.starts_with("/_workspace/"))
        || base.starts_with("//")
        || path.contains('#')
        || path.contains('\\')
        || path.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(format!("refusing unsafe secret endpoint path: {path}"));
    }
    for segment in base.split('/').skip(1) {
        if segment.is_empty() || segment == "." || segment == ".." {
            return Err(format!("refusing unsafe secret endpoint path: {path}"));
        }
    }
    Ok(())
}

/// Interpolates `{key}` placeholders in a secret endpoint template with URL-encoded values,
/// and appends any remaining string or string-array flags (e.g. `baseUrl`, `model`, `hosts`)
/// as query parameters. Refuses unsafe paths, path traversal, or unsupported flag types.
pub fn secret_path(
    template: &str,
    input: &serde_json::Map<String, Value>,
) -> Result<String, String> {
    if !(template.starts_with("/_me/") || template.starts_with("/_workspace/"))
        || template.starts_with("//")
        || template.contains('#')
        || template.contains('\\')
        || template.contains("..")
        || template
            .chars()
            .any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(format!(
            "refusing unsafe secret endpoint template: {template}"
        ));
    }
    let mut out = String::with_capacity(template.len());
    let mut used = std::collections::HashSet::new();
    let mut rest = template;
    while let Some(open) = rest.find('{') {
        out.push_str(&rest[..open]);
        let after = &rest[open + 1..];
        let Some(close) = after.find('}') else {
            return Err(format!("invalid secret endpoint template: {template}"));
        };
        let key = &after[..close];
        let val = input
            .get(key)
            .and_then(Value::as_str)
            .ok_or_else(|| format!("missing {key} for {template}"))?;
        if val.is_empty() || val == "." || val == ".." || val.chars().any(|c| c.is_control()) {
            return Err(format!("invalid {key} value for secret endpoint"));
        }
        used.insert(key.to_string());
        push_url_encoded(&mut out, val);
        rest = &after[close + 1..];
    }
    out.push_str(rest);
    validate_secret_path(&out)?;
    let mut extras: Vec<(&String, String)> = Vec::new();
    for (k, v) in input {
        if used.contains(k.as_str()) || k.as_str() == "value" || k.as_str() == "apiKey" {
            continue;
        }
        match v {
            Value::String(s) => extras.push((k, s.clone())),
            Value::Array(items) => {
                let mut parts = Vec::with_capacity(items.len());
                for item in items {
                    let Some(s) = item.as_str() else {
                        return Err(format!(
                            "unsupported non-string element in --{k} for secret upload"
                        ));
                    };
                    parts.push(s);
                }
                extras.push((k, parts.join(",")));
            }
            _ => {
                return Err(format!(
                    "unsupported --{k} flag for secret upload (only string or string list flags are forwarded)"
                ));
            }
        }
    }
    extras.sort_by(|a, b| a.0.cmp(b.0));
    if !extras.is_empty() {
        out.push(if out.contains('?') { '&' } else { '?' });
        for (idx, (k, v)) in extras.iter().enumerate() {
            if idx > 0 {
                out.push('&');
            }
            push_url_encoded(&mut out, k);
            out.push('=');
            push_url_encoded(&mut out, v);
        }
    }
    validate_secret_path(&out)?;
    Ok(out)
}

pub fn signed_out(c: &Credentials) -> Failure {
    Failure::SignedOut(format!(
        "{} no longer takes this sign-in: run `openbelt login`",
        c.url
    ))
}

/// A response body's JSON-RPC messages: one JSON object, or SSE `data:` events.
fn messages(text: &str) -> Vec<Value> {
    let t = text.trim_start();
    if t.starts_with('{') || t.starts_with('[') {
        return match serde_json::from_str::<Value>(t) {
            Ok(Value::Array(a)) => a,
            Ok(v) => vec![v],
            Err(_) => vec![],
        };
    }
    let mut out = vec![];
    let mut data = String::new();
    for line in text.lines().chain(std::iter::once("")) {
        if let Some(d) = line.strip_prefix("data:") {
            data.push_str(d.trim_start());
        } else if line.is_empty() && !data.is_empty() {
            if let Ok(v) = serde_json::from_str(&data) {
                out.push(v);
            }
            data.clear();
        }
    }
    out
}
