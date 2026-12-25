use crate::{
    auth,
    commands::Error,
    mcp::{Failure, Session},
};
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

type Result<T> = std::result::Result<T, Error>;

fn err(msg: impl ToString) -> Error {
    Error::Usage(msg.to_string())
}

impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Self {
        err(e)
    }
}

fn field<'a>(v: &'a Value, name: &str) -> Result<&'a str> {
    v[name].as_str().filter(|s| !s.is_empty()).ok_or_else(|| {
        err(format!(
            "missing {name}, update the OpenBelt server before using checkouts"
        ))
    })
}

fn now() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos()
}

fn real(p: &Path) -> Result<()> {
    if p.is_symlink() {
        return Err(err(format!("refusing symlink {}", p.display())));
    }
    Ok(())
}

fn load<T: serde::de::DeserializeOwned>(path: &Path) -> Result<T> {
    real(path)?;
    serde_json::from_slice(&fs::read(path)?).map_err(|e| err(format!("{}: {e}", path.display())))
}

fn save(path: &Path, val: &impl Serialize) -> Result<()> {
    real(path.parent().unwrap())?;
    real(path)?;
    auth::write_private(path, &serde_json::to_string_pretty(val).map_err(err)?).map_err(err)
}

#[derive(Serialize, Deserialize, PartialEq, Clone, Debug)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Preview,
    Manual,
    Live,
}

#[derive(Serialize, Deserialize, PartialEq, Clone)]
struct Binding {
    server: String,
    workspace_id: String,
}

#[derive(Serialize, Deserialize, PartialEq)]
struct Config {
    #[serde(flatten)]
    binding: Binding,
    mode: Mode,
}

#[derive(Serialize, Deserialize)]
struct Metadata {
    #[serde(flatten)]
    binding: Binding,
    slug: String,
    app_id: String,
    live: Option<String>,
    preview: Option<String>,
    env: String,
    digest: String,
}
struct Root {
    dir: PathBuf,
    config: Config,
}
const CONFIG: &str = ".openbelt/config.json";
const META: &str = ".openbelt/metadata.json";
const GUIDE: &str = "# OpenBelt\n\nOpenBelt builds and runs web apps. Each folder directly under apps/ is one app.\nUse the app slug as its folder name. Never nest apps.\n\nRun `openbelt docs` or visit https://openbelt.com/docs if the CLI is unavailable.\n";
fn discover(path: &Path) -> Option<PathBuf> {
    path.ancestors()
        .find(|p| p.join(CONFIG).exists())
        .map(Path::to_owned)
}

fn binding(s: &mut Session) -> Result<Binding> {
    let who = s.call("whoami", json!({}))?;
    Ok(Binding {
        server: s.credentials.url.clone(),
        workspace_id: field(&who, "workspace_id")?.into(),
    })
}

fn init(s: &mut Session, args: &[String]) -> Result<()> {
    let mut dest = None;
    let mut mode = Mode::Preview;
    let mut args = args.iter();
    while let Some(a) = args.next() {
        match a.as_str() {
            "--mode" => {
                mode = match args.next().map(String::as_str) {
                    Some("live") => Mode::Live,
                    Some("manual") => Mode::Manual,
                    Some("preview") => Mode::Preview,
                    _ => return Err(err("use --mode preview, manual or live")),
                }
            }
            _ if !a.starts_with('-') && dest.is_none() => dest = Some(a.as_str()),
            _ => return Err(err("openbelt init [dir] [--mode preview|manual|live]")),
        }
    }
    let config = Config {
        binding: binding(s)?,
        mode,
    };
    let dir = Path::new(dest.unwrap_or("."));
    fs::create_dir_all(dir)?;
    let dir = dir.canonicalize()?;
    if discover(&dir).is_some() {
        return Err(err("already inside an OpenBelt workspace"));
    }
    for p in ["apps", ".openbelt", ".gitignore"] {
        real(&dir.join(p))?
    }
    fs::create_dir_all(dir.join("apps"))?;
    for (name, body) in [("AGENTS.md", GUIDE), ("CLAUDE.md", "@AGENTS.md\n")] {
        let p = dir.join(name);
        if !p.exists() {
            fs::File::create_new(p)?.write_all(body.as_bytes())?
        }
    }
    let ignore = dir.join(".gitignore");
    if !fs::read_to_string(&ignore)
        .unwrap_or_default()
        .lines()
        .any(|line| line == ".openbelt/")
    {
        fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(ignore)?
            .write_all(b"\n.openbelt/\n")?;
    }
    save(&dir.join(CONFIG), &config)?;
    println!(
        "{} bound to {} ({:?})",
        dir.display(),
        config.binding.server,
        config.mode
    );
    Ok(())
}

fn slug(name: &str) -> Result<()> {
    let reserved = matches!(name, "aux" | "nul" | "prn" | "con")
        || ["com", "lpt"].iter().any(|p| {
            name.strip_prefix(p)
                .is_some_and(|n| n.len() == 1 && matches!(n.as_bytes()[0], b'1'..=b'9'))
        });
    if reserved
        || name.is_empty()
        || name.len() > 40
        || name.starts_with('-')
        || name.ends_with('-')
        || name.contains("--")
        || !name
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
    {
        return Err(err(format!(
            "invalid app folder {name:?}. Use 1–40 lowercase letters or digits separated by single dashes, avoiding reserved device names."
        )));
    }
    Ok(())
}

fn snapshot(dir: &Path) -> Result<(Vec<Value>, String)> {
    let mut files = vec![];
    walk(true, dir, dir, &mut files)?;
    if !files.iter().any(|f| f["path"] == "index.html") {
        return Err(err(format!(
            "{} needs index.html directly inside it",
            dir.display()
        )));
    }
    let digest = b64(&Sha256::digest(serde_json::to_vec(&files).map_err(err)?));
    Ok((files, digest))
}

impl Root {
    fn open(s: &mut Session, dir: PathBuf) -> Result<Self> {
        real(&dir.join(".openbelt"))?;
        real(&dir.join("apps"))?;
        let config: Config = load(&dir.join(CONFIG))?;
        if config.binding != binding(s)? {
            return Err(err(format!(
                "wrong workspace. Sign in to {}",
                config.binding.server
            )));
        }
        Ok(Self { dir, config })
    }

    fn lock(&self) -> Result<fs::File> {
        let p = self.dir.join(".openbelt/lock");
        real(&p)?;
        let lock = fs::OpenOptions::new().create(true).append(true).open(p)?;
        lock.lock()?;
        Ok(lock)
    }

    fn path(&self, name: &str) -> Result<PathBuf> {
        slug(name)?;
        let p = self.dir.join("apps").join(name);
        real(&p)?;
        real(&p.join(".openbelt"))?;
        if p.exists() && p.canonicalize()?.file_name() != Some(name.as_ref()) {
            return Err(err("folder case must match the slug exactly"));
        }
        Ok(p)
    }

    fn meta(&self, name: &str) -> Result<Option<Metadata>> {
        let p = self.path(name)?.join(META);
        real(&p)?;
        if !p.try_exists()? {
            if p.parent().unwrap().exists() {
                return Err(err(
                    "missing checkout metadata. Restore the original checkout or move it aside",
                ));
            }
            return Ok(None);
        }
        let m: Metadata = load(&p)?;
        if m.binding != self.config.binding || m.slug != name {
            return Err(err(format!(
                "{name}: copied or renamed checkout. Move it back or detach before creating a new app"
            )));
        }
        Ok(Some(m))
    }

    fn fresh(&self, name: &str, id: &str, digest: String) -> Metadata {
        Metadata {
            binding: self.config.binding.clone(),
            slug: name.into(),
            app_id: id.into(),
            live: None,
            preview: None,
            env: format!("local-{:x}", now()),
            digest,
        }
    }

    fn deploy(&self, s: &mut Session, name: &str, watch: bool) -> Result<Value> {
        let _lock = self.lock()?;
        let dir = self.path(name)?;
        let old = self.meta(name)?;
        let (mut files, digest) = snapshot(&dir)?;
        let preview = self.config.mode == Mode::Preview;
        let mut meta = old.unwrap_or_else(|| self.fresh(name, "", String::new()));
        if watch && meta.digest == digest {
            return Ok(Value::Null);
        }
        s.preupload_deploy_blobs(name, &mut files)?;
        let mut args = json!({"app":name,"files":files});
        if meta.app_id.is_empty() {
            args["create_only"] = json!(true)
        } else {
            args["expected_app_id"] = json!(meta.app_id);
            if !preview && meta.preview.is_some() {
                return Err(err("publish the pending preview before switching to live"));
            }
            args["base_version"] = json!(
                meta.preview
                    .as_ref()
                    .or(meta.live.as_ref())
                    .ok_or_else(|| err("missing checkout version"))?
            );
        }
        if preview {
            args["preview"] = json!(meta.env)
        }
        let r = s.call("deploy_app", args)?;
        meta.app_id = field(&r, "app_id")?.into();
        let version = Some(field(&r, "version")?.into());
        if preview {
            meta.preview = version
        } else {
            meta.live = version
        }
        meta.digest = digest;
        self.path(name)?;
        if !dir.is_dir() {
            return Err(err(
                "folder moved while deploying, check the remote version",
            ));
        }
        save(&dir.join(META), &meta)?;
        Ok(r)
    }

    fn publish(&self, s: &mut Session, name: &str) -> Result<()> {
        let _lock = self.lock()?;
        let mut m = self.meta(name)?.ok_or_else(|| err("no checkout"))?;
        let dir = self.path(name)?;
        let version = m
            .preview
            .as_ref()
            .ok_or_else(|| err("no local preview to publish"))?;
        if snapshot(&dir)?.1 != m.digest {
            return Err(err("local changes pending. Deploy them before publishing"));
        }
        let result=s.call("promote_app",json!({"apps":[name],"env":m.env,"expected_app_id":m.app_id,"expected_version":version}))?;
        m.live = m.preview.take();
        save(&dir.join(META), &m)?;
        println!("{}", result);
        Ok(())
    }

    fn archive(&self, name: &str) -> Result<PathBuf> {
        let src = self.path(name)?;
        let dest = self.dir.join(".openbelt").join(format!("{name}-{}", now()));
        fs::rename(src, &dest)?;
        Ok(dest)
    }

    fn pull(&self, s: &mut Session, name: &str) -> Result<()> {
        let _lock = self.lock()?;
        let dir = self.path(name)?;
        let old = self.meta(name)?;
        let clean = || -> Result<()> {
            if let Some(m) = &old {
                if m.preview.is_some() || snapshot(&dir)?.1 != m.digest {
                    return Err(err(
                        "local changes or preview pending. Publish or detach first",
                    ));
                }
            } else if dir.try_exists()? {
                return Err(err("folder already exists. Move it aside first"));
            }
            Ok(())
        };
        clean()?;
        let r = s.call("app_files", json!({"app":name}))?;
        let id = field(&r, "app_id")?;
        let version = field(&r, "version")?;
        if old.as_ref().is_some_and(|m| m.app_id != id) {
            return Err(err("the remote app was replaced. Detach before pulling"));
        }
        if old.as_ref().and_then(|m| m.live.as_deref()) == Some(version) {
            println!("{name} already at {version}");
            return Ok(());
        }
        let tmp = self.dir.join(".openbelt").join(format!("pull-{}", now()));
        fs::create_dir(&tmp)?;
        let result = (|| -> Result<()> {
            for entry in r["files"].as_array().ok_or_else(|| err("missing files"))? {
                let path = field(entry, "path")?;
                if path.contains(['\\', ':'])
                    || path
                        .split('/')
                        .any(|p| p.is_empty() || p.starts_with('.') || p == "node_modules")
                {
                    return Err(err(format!("unsupported path: {path}")));
                }
                let mut file = entry.clone();
                if file.get("omitted").is_some() {
                    let single = s.call(
                        "app_files",
                        json!({"app":name,"version":version,"paths":[path]}),
                    )?;
                    if field(&single, "app_id")? != id {
                        return Err(err("remote identity changed during pull"));
                    }
                    file = single["files"][0].clone();
                    if file["path"] != path {
                        return Err(err("incomplete file response"));
                    }
                }
                let bytes = if let Some(content) = file["content"].as_str() {
                    content.as_bytes().to_vec()
                } else {
                    base64::engine::general_purpose::STANDARD
                        .decode(
                            file["base64"]
                                .as_str()
                                .ok_or_else(|| err(format!("missing content for {path}")))?,
                        )
                        .map_err(err)?
                };
                let target = tmp.join(path);
                fs::create_dir_all(target.parent().unwrap())?;
                fs::File::create_new(&target)?.write_all(&bytes)?;
            }
            let mut m = self.fresh(name, id, snapshot(&tmp)?.1);
            m.live = Some(version.into());
            save(&tmp.join(META), &m)?;
            clean()?;
            let backup = if old.is_some() {
                Some(self.archive(name)?)
            } else {
                None
            };
            if let Err(e) = fs::rename(&tmp, &dir) {
                if let Some(b) = backup {
                    fs::rename(b, &dir)?
                }
                return Err(e.into());
            }
            if let Some(b) = backup {
                println!("previous checkout saved at {}", b.display())
            }
            println!("{name} ({version}) in {}", dir.display());
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_dir_all(&tmp);
        }
        result
    }

    fn names(&self) -> Result<Vec<String>> {
        let mut names = vec![];
        for entry in fs::read_dir(self.dir.join("apps"))? {
            let e = entry?;
            let name = e
                .file_name()
                .into_string()
                .map_err(|_| err("invalid folder name"))?;
            if !name.starts_with('.') && !e.file_type()?.is_file() {
                names.push(name)
            }
        }
        names.sort();
        Ok(names)
    }

    fn status(&self, as_json: bool) -> Result<()> {
        let mut apps = vec![];
        for name in self.names()? {
            let status = (|| -> Result<Value> {
                let Some(m) = self.meta(&name)? else {
                    return Ok(json!({"app":name,"state":"unbound"}));
                };
                let dirty = snapshot(&self.path(&name)?)?.1 != m.digest;
                Ok(
                    json!({"app":name,"state":if dirty{"edited"}else{"clean"},"live":m.live,"preview":m.preview}),
                )
            })();
            apps.push(
                status
                    .unwrap_or_else(|e| json!({"app":name,"state":"invalid","problem":message(e)})),
            );
        }
        if as_json {
            println!(
                "{}",
                json!({"server":self.config.binding.server,"mode":self.config.mode,"apps":apps})
            );
        } else {
            println!("{} · {:?}", self.config.binding.server, self.config.mode);
            for app in apps {
                println!(
                    "{} {} live={} preview={} {}",
                    app["app"].as_str().unwrap_or_default(),
                    app["state"].as_str().unwrap_or_default(),
                    app["live"].as_str().unwrap_or("-"),
                    app["preview"].as_str().unwrap_or("-"),
                    app["problem"].as_str().unwrap_or_default()
                );
            }
        }
        Ok(())
    }

    fn watch(&self, s: &mut Session, once: bool) -> Result<()> {
        if self.config.mode == Mode::Manual {
            return Err(err("manual mode: use openbelt app deploy apps/<slug>"));
        }
        let mut seen = BTreeMap::new();
        let mut pending = BTreeMap::new();
        let mut problems = BTreeMap::new();
        let initial = self
            .names()?
            .into_iter()
            .collect::<std::collections::BTreeSet<_>>();
        println!("watching {} ({:?})", self.dir.display(), self.config.mode);
        loop {
            real(&self.dir.join(".openbelt"))?;
            if load::<Config>(&self.dir.join(CONFIG))? != self.config {
                return Err(err("workspace configuration changed. Restart the watcher"));
            }
            real(&self.dir.join("apps"))?;
            let names = self.names()?;
            seen.retain(|n, _| names.binary_search(n).is_ok());
            pending.retain(|n, _| names.binary_search(n).is_ok());
            problems.retain(|n, _| names.binary_search(n).is_ok());
            for name in names {
                let run = (|| -> Result<()> {
                    let dir = self.path(&name)?;
                    let tracked = self.meta(&name)?.is_some();
                    if !tracked
                        && !dir.join("index.html").exists()
                        && fs::read_dir(&dir)?.next().is_none()
                    {
                        return Ok(());
                    }
                    if !tracked && (initial.contains(&name) || self.config.mode == Mode::Live) {
                        if seen.insert(name.clone(), String::new()).is_none() {
                            println!(
                                "{name}: unbound, run openbelt app deploy apps/{name} to create"
                            )
                        }
                        return Ok(());
                    }
                    let stamp = stamp(&dir)?;
                    if seen.get(&name) == Some(&stamp) {
                        return Ok(());
                    }
                    if !once && pending.get(&name) != Some(&stamp) {
                        pending.insert(name.clone(), stamp);
                        return Ok(());
                    }
                    pending.remove(&name);
                    seen.insert(name.clone(), stamp);
                    let r = self.deploy(s, &name, true)?;
                    problems.remove(&name);
                    if !r.is_null() {
                        println!(
                            "{name} {} {}",
                            field(&r, "version")?,
                            r.get("previewUrl")
                                .unwrap_or(&r["url"])
                                .as_str()
                                .unwrap_or_default()
                        )
                    }
                    Ok(())
                })();
                if let Err(e) = run {
                    if once {
                        return Err(e);
                    }
                    let problem = message(e);
                    if problems.get(&name) != Some(&problem) {
                        eprintln!("{name}: {problem}");
                        problems.insert(name, problem);
                    }
                }
            }
            if once {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(500));
        }
    }
}

fn message(e: Error) -> String {
    match e {
        Error::Usage(m) | Error::Failed(Failure::Error(m) | Failure::SignedOut(m)) => m,
    }
}

fn stamp(dir: &Path) -> Result<String> {
    fn visit(dir: &Path, h: &mut Sha256) -> Result<()> {
        let mut entries = fs::read_dir(dir)?.collect::<std::io::Result<Vec<_>>>()?;
        entries.sort_by_key(|e| e.file_name());
        for e in entries {
            let name = e.file_name();
            if name.to_string_lossy().starts_with('.') || name == "node_modules" {
                continue;
            }
            let ty = e.file_type()?;
            if ty.is_symlink() {
                return Err(err("symlink in app"));
            }
            let m = e.metadata()?;
            h.update(format!("{:?}-{:?}-{}", e.path(), m.modified()?, m.len()));
            if ty.is_dir() {
                visit(&e.path(), h)?
            }
        }
        Ok(())
    }
    let mut h = Sha256::new();
    visit(dir, &mut h)?;
    Ok(b64(&h.finalize()))
}
pub(crate) fn check_pull_destination(path: &Path) -> Result<()> {
    let target = std::env::current_dir()?.join(path);
    let parent = target
        .ancestors()
        .find(|p| p.exists())
        .ok_or_else(|| err("no existing parent folder"))?
        .canonicalize()?;
    if discover(&parent).is_some() || target.join(META).exists() {
        return Err(err(
            "managed destination. Run openbelt app pull <slug> inside its workspace",
        ));
    }
    Ok(())
}

fn here() -> Result<PathBuf> {
    discover(&std::env::current_dir()?).ok_or_else(|| err("run openbelt init first"))
}

pub fn command(s: &mut Session, args: &[String]) -> Option<Result<()>> {
    let a = args.iter().map(String::as_str).collect::<Vec<_>>();
    let root = |s: &mut Session| Root::open(s, here()?);
    Some(match a.as_slice() {
        ["init", rest @ ..] if !rest.contains(&"--help") && !rest.contains(&"-h") => {
            init(s, &args[1..])
        }
        ["watch"] | ["watch", "--once"] => root(s).and_then(|r| r.watch(s, a.len() == 2)),
        ["app", "status"] | ["app", "status", "--json"] => {
            root(s).and_then(|r| r.status(a.len() == 3))
        }
        ["app", "publish", name] if !name.starts_with('-') => {
            root(s).and_then(|r| r.publish(s, name))
        }
        ["app", "detach", name] if !name.starts_with('-') => root(s).and_then(|r| {
            let _lock = r.lock()?;
            println!("moved to {}", r.archive(name)?.display());
            Ok(())
        }),
        ["init" | "watch", ..] | ["app", "status" | "publish" | "detach", ..] => {
            if !a.iter().any(|arg| matches!(*arg, "--help" | "-h")) {
                return Some(Err(err("invalid arguments. Run openbelt --help")));
            }
            println!(
                "openbelt init [dir] [--mode preview|manual|live]\nopenbelt watch [--once]\nopenbelt app status | publish <slug> | detach <slug>"
            );
            Ok(())
        }
        _ => return None,
    })
}

pub fn deploy_if_bound(s: &mut Session, path: &Path, flags: bool) -> Option<Result<Value>> {
    let dir = match path.canonicalize() {
        Ok(d) => d,
        Err(e) => return Some(Err(e.into())),
    };
    if path.is_symlink()
        && (discover(&dir).is_some()
            || path
                .parent()
                .and_then(|p| p.canonicalize().ok())
                .and_then(|p| discover(&p))
                .is_some())
    {
        return Some(Err(err("refusing symlink as app directory")));
    }
    let Some(root) = discover(&dir) else {
        if dir.join(META).exists()
            || std::env::current_dir()
                .ok()
                .and_then(|p| discover(&p))
                .is_some()
        {
            return Some(Err(err(
                "app outside its bound workspace. Check the folder and sign-in",
            )));
        }
        return None;
    };
    Some((|| {
        if flags || dir.parent() != Some(root.join("apps").as_path()) {
            return Err(err(
                "use openbelt app deploy apps/<slug> without overrides in a managed workspace",
            ));
        }
        let name = dir
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| err("invalid folder name"))?;
        Root::open(s, root)?.deploy(s, name, false)
    })())
}

pub fn pull_if_bound(s: &mut Session, name: &str, flags: bool) -> Option<Result<()>> {
    let root = discover(&std::env::current_dir().ok()?)?;
    if flags {
        return Some(Err(err(
            "use openbelt app pull <slug> without overrides in a managed workspace",
        )));
    }
    Some(Root::open(s, root).and_then(|r| r.pull(s, name)))
}
const SKIP: &[&str] = &["node_modules", ".git", ".DS_Store"];

pub(crate) fn walk(managed: bool, dir: &Path, base: &Path, out: &mut Vec<Value>) -> Result<()> {
    let mut entries: Vec<_> = fs::read_dir(dir)
        .map_err(|e| err(format!("can't read {}: {e}", dir.display())))?
        .collect::<std::io::Result<_>>()
        .map_err(|e| err(e.to_string()))?;
    entries.sort_by_key(|e| e.file_name());
    for e in entries {
        let name = e
            .file_name()
            .into_string()
            .map_err(|_| err("invalid filename encoding"))?;
        if managed && name.contains('\\') {
            return Err(err("backslash in filename"));
        }
        if managed && dir != base && name == ".openbelt" {
            return Err(err("nested checkout: keep apps directly under apps/"));
        }
        if SKIP.contains(&name.as_str()) || name.starts_with('.') {
            continue;
        }
        let p = e.path();
        let ty = if managed {
            e.file_type()?
        } else {
            fs::metadata(&p)?.file_type()
        };
        if !(ty.is_file() || ty.is_dir()) {
            return Err(err(format!("unsupported file or symlink: {}", p.display())));
        }
        if managed && dir != base && name == "openbelt.json" {
            return Err(err("nested openbelt.json: keep apps directly under apps/"));
        }
        if ty.is_dir() {
            walk(managed, &p, base, out)?;
            continue;
        }
        let rel = p
            .strip_prefix(base)
            .unwrap()
            .to_string_lossy()
            .replace('\\', "/");
        let bytes = fs::read(&p).map_err(|e| err(format!("can't read {}: {e}", p.display())))?;
        out.push(match String::from_utf8(bytes) {
            Ok(text) if !text.contains('\0') => json!({ "path": rel, "content": text }),
            Ok(text) => json!({ "path": rel, "base64": b64(text.as_bytes()) }),
            Err(e) => json!({ "path": rel, "base64": b64(e.as_bytes()) }),
        });
    }
    Ok(())
}

fn b64(b: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(b)
}
