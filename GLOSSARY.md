# Glossary

OpenBelt's words. Use them in code, docs, UI copy and PR titles. Never use the _Avoid_ words.

**Workspace**: One company's shared place for its people, apps, data and connections. Workspaces never see each other.
_Avoid_: org, organization, tenant, team

**App**: What people and agents build: a folder of static files on its own host, with the shared SDK and its own data.
_Avoid_: site, mini-app, project

**Preview environment**: A named, separate set of data where apps run unreleased versions until promoted.
_Avoid_: preview (alone), staging, sandbox

**Live**: The version and data of an app that real people use.
_Avoid_: prod (that is OpenBelt's own server)

**Starter app**: A tested app anyone adds to their workspace in a second, with its first data: theirs to use, change or delete.
_Avoid_: template, sample app, demo app

**Remix**: An app made from another app you can see, as your own: its files and the data you can read. To remix an app makes one. The remix says what it was remixed from, and that app lists its remixes.
_Avoid_: fork, clone, duplicate, copy (as a name for it: a remix copies files, and what it makes is a remix)

**Apps**: The workspace's home page: New apps, Jump back in (what you opened last), and every app you can open, with filters for yours and the starter apps.
_Avoid_: gallery, dashboard, main site, app store

**Person**: Someone in a workspace. Their role is admin or member; the person who made an app is its owner.
_Avoid_: user, account

**Agent**: An AI tool (Claude Code, Codex, pi, opencode) signed in to a workspace over MCP as one person.
_Avoid_: bot, client, assistant

**Token**: A key that signs in code that can't sign in itself, such as CI, as one person.
_Avoid_: API key (that is a secret an app's functions send)

**Connection**: A service (an MCP server or an HTTP API) that a workspace's agents and apps call through OpenBelt, with its tools and its sign-in. Admins add it from the catalog or by address.
_Avoid_: connector (claude.ai and SCIM use that word), integration

**Read / Edit**: A connection's access levels (**Read only** and **Read and edit**) and its collapsible tool sections (**Read** and **Edit**).
_Avoid_: Changes (as a tool filter, section or row label)

**View as**: An admin sees the workspace as one person sees it, or as a new member of a group would, read only. A band across every page says "Viewing as".
_Avoid_: impersonate, act as, preview (that is a preview environment)

**App frame**: The workspace's wrapper that opens an app with its panel.
_Avoid_: site frame

**Directory**: Where a company keeps its people and groups (Okta, Microsoft Entra ID, authentik), which can keep a workspace's people in step with it over SCIM.
_Avoid_: identity provider, IdP, SCIM app (in UI copy; SCIM stays in field labels and docs)

**Sync**: A directory adding, changing and removing a workspace's people and groups. The People page's Sync tab; "Sync with Okta", "Stop syncing".
_Avoid_: directory sync, provisioning, SSO (that is sign-in)

**Operator**: Whoever runs the OpenBelt server, with its routes at `/_ops`.
_Avoid_: platform admin (admin is a workspace's role), platform owner
