export {
  AiKeyProvider,
  AutomationProvider,
  isAutomationProvider,
  AiPickerProviderIdSchema,
  AiProviderIdSchema,
  AiScopeSchema,
  isValidAiProviderSlug,
} from "./ai.ts"

export type { AiPickerProviderId, AiProviderId, AiScope } from "./ai.ts"

export {
  Conflict,
  ConnectLink,
  Denied,
  Missing,
  ReconnectKind,
  Refused,
  newTrace,
} from "./errors.ts"

export type { ErrorCode } from "./errors.ts"

export {
  AppName,
  Collection,
  DatasetName,
  DocId,
  FunctionName,
  NetworkHost,
  SecretName,
  WorkspaceId,
  WorkspaceName,
  agentNameProblem,
  appNameProblem,
  appPath,
  collectionProblem,
  docIdProblem,
  envDataset,
  envNameProblem,
  envProblem,
  isSlug,
  isWorkspaceName,
  newDocId,
  secretNameProblem,
} from "./ids.ts"

export type { Workspace } from "./ids.ts"

export {
  ANONYMOUS,
  ChangePage,
  Doc,
  DocPage,
  RunAuthority,
  TRIGGERS,
  authorityOf,
  bookedAuthority,
  laterAuthority,
  writeAuthority,
} from "./docs.ts"

export type { Actor, BatchWrite, Change, Json, Writer } from "./docs.ts"

export {
  Email,
  Group,
  GroupIcon,
  Joining,
  ManagementAnswer,
  Person,
  PersonId,
  Role,
  Viewer,
  WhoAmI,
  emailOf,
  groupNameProblem,
  newMemberEmail,
  newMemberOf,
} from "./people.ts"

export type { ViewingAs } from "./people.ts"

export {
  AgentApps,
  AgentLevel,
  ApiToken,
  CONNECTIONS_LIMITED_CANT_MANAGE,
  DEFAULT_LEVEL,
  HOLDS_ALL,
  LEVELS,
  LIMITED_CANT_MANAGE,
  appsMay,
  appsName,
  connectionsOf,
  decodeAgentApps,
  dialsLine,
  goesTo,
  grantAllows,
  grantFor,
  grantRefusal,
  heldFromForm,
  holdsEveryConnection,
  holdsEverything,
  levelOf,
  levelRefusal,
  narrowApps,
  narrowLevel,
  notInApps,
  onApps,
  storedApps,
  storedConnections,
} from "./agents.ts"

export type { AgentConnections, AppCounts, ConnectionGrant, Held } from "./agents.ts"

export {
  CapWindow,
  CatalogAdd,
  ConnectionLimitsBody,
  ConnectionView,
  CredentialOwner,
  Fix,
  Level,
  NOTE_MAX,
  Want,
  connectionNameProblem,
} from "./connections.ts"

export type { RunsAs } from "./connections.ts"

export {
  AggregateResult,
  AppConfig,
  CONFIG_LIMITS,
  FIELD_PATH_PATTERN,
  HTTP_ROUTE_METHODS,
  PublicBlock,
  aiEnabledOf,
  aiWebSearchOf,
  appTitleOf,
  collectionIndexesOf,
  collectionLineOf,
  collectionSchemaOf,
  collectionSearchOf,
  contractOf,
  crossOriginIsolatedOf,
  isOwnerSchedule,
  ownerScheduleAiOf,
  ownerScheduleToolsOf,
  secretsOf,
} from "./config.ts"

export type {
  AggregateDefinition,
  AppTools,
  CollectionEntry,
  FunctionContract,
  HttpRouteMethod,
  HttpRouteSpec,
  OwnerScheduleAi,
  PublicOp,
  Schedule,
  SecretDeclared,
  ToolBinding,
  Webhook,
} from "./config.ts"

export {
  AppEdit,
  AppFile,
  AppInfo,
  AppLimitEntry,
  AppLimitSource,
  AppLimitsOverride,
  AppLimitsView,
  AppStorageView,
  AppView,
  Deployed,
  FileContent,
  HookRefusals,
  Inventory,
  LineRange,
  LogLine,
  PublicView,
  RunView,
  DeviceTarget,
  deviceTargets,
  StoredView,
  privateApp,
} from "./apps.ts"

export type {
  AppRecord,
  CollectionDetail,
  CollectionSummary,
  Environment,
  Excerpt,
  FunctionDetail,
  FunctionSummary,
  ScheduleView,
  VersionEntry,
} from "./apps.ts"

export {
  BrowserReport,
  CHECK_ACTIONS,
  CheckReport,
  CheckStep,
  KEYS,
  MODIFIERS,
  OUTSIDE_CHECK_HEADER,
  PersonName,
  TEST_PEOPLE_LIVE,
  outsideCheck,
  strayCheck,
  testEmail,
  testName,
} from "./check.ts"

export {
  ADMIN_ACTIONS,
  AUTO_UPDATE_HEADER,
  OWN_ACTIONS,
  PaidPlan,
  Plan,
  SETTINGS_ACTIONS,
  SettingsAction,
  THEME_HEADER,
  Theme,
  ThemeChange,
  actionPath,
  isAdminAction,
  isOwnAction,
  planSubtitle,
} from "./settings.ts"

export type { AdminAction, OwnAction } from "./settings.ts"

export {
  defineOperation,
  OPERATION_NAMES,
  OPERATIONS,
  operationRequest,
} from "./operations/index.ts"

export type {
  AnyOperationSpec,
  OperationMethod,
  OperationName,
  OperationParams,
} from "./operations/index.ts"

export {
  GatewayMutatingRoutes,
  LEGACY_GAP_BASELINE,
  MANAGEMENT_ROUTE_EXEMPTIONS,
  PanelChangeParity,
  SettingsActionParity,
  matchDashboardControl,
} from "./operations/parity.ts"

export type {
  DashboardControlMatch,
  GatewayInfraKind,
  GatewayRouteParity,
  HumanOnlyKind,
  PanelMutableField,
  ParityEntry,
  ParityMcpToolName,
} from "./operations/parity.ts"
