declare module "@anthropic-ai/claude-agent-sdk" {
  export interface ClaudeSdkMessage {
    type?: string
    subtype?: string
    session_id?: string
    model?: string
    apiKeySource?: string
    claude_code_version?: string
    permissionMode?: string
    tools?: ReadonlyArray<string>
    mcp_servers?: ReadonlyArray<{ name?: string; status?: string }>
    event?: {
      type?: string
      index?: number
      content_block?: { type?: string; id?: string; name?: string }
      delta?: { type?: string; text?: string; thinking?: string; partial_json?: string }
    }
    message?: {
      content?: ReadonlyArray<{
        type?: string
        id?: string
        name?: string
        input?: unknown
        text?: string
        tool_use_id?: string
        is_error?: boolean
        content?: unknown
      }>
    }
    result?: string
    errors?: ReadonlyArray<string>
    is_error?: boolean
    total_cost_usd?: number
    num_turns?: number
    usage?: unknown
    modelUsage?: unknown
  }

  export interface ClaudeQueryOptions {
    pathToClaudeCodeExecutable?: string
    cwd?: string
    abortController?: AbortController
    env?: NodeJS.ProcessEnv
    persistSession?: boolean
    settingSources?: ReadonlyArray<string>
    settings?: { disableAllHooks?: boolean }
    systemPrompt?: { type: string; preset: string; append: string }
    includePartialMessages?: boolean
    maxTurns?: number
    permissionMode?: string
    allowDangerouslySkipPermissions?: boolean
    tools?: ReadonlyArray<string>
    allowedTools?: ReadonlyArray<string>
    mcpServers?: {
      [name: string]: {
        type: string
        url: string
        headers?: { [header: string]: string }
      }
    }
    strictMcpConfig?: boolean
    model?: string
    resume?: string
    stderr?: (chunk: string) => void
  }

  export interface ClaudeQuery extends AsyncIterable<ClaudeSdkMessage> {
    initializationResult(): Promise<{
      account?: {
        email?: string
        subscriptionType?: string
        apiProvider?: string
      }
      models?: ReadonlyArray<{ value?: string }>
    }>
    close(): void
    interrupt?(): Promise<void>
  }

  export function query(params: {
    prompt: string | AsyncIterable<unknown>
    options?: ClaudeQueryOptions
  }): ClaudeQuery
}
