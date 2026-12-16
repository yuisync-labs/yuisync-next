export type LunaRole = 'system' | 'user' | 'assistant' | 'tool'

export type LunaMessage = Readonly<{
  role: LunaRole
  content: string | null
  tool_call_id?: string
  tool_calls?: readonly LunaProviderToolCall[]
}>

export type LunaProviderToolCall = Readonly<{
  id: string
  type: 'function'
  function: Readonly<{ name: string; arguments: string }>
}>

export type LunaToolDefinition = Readonly<{
  name: string
  description: string
  parameters: Readonly<Record<string, unknown>>
}>

export type LunaToolSuccess<T = unknown> = Readonly<{ ok: true; data: T }>
export type LunaToolFailure = Readonly<{
  ok: false
  code: string
  retryable: boolean
  missing_fields?: readonly string[]
  validation_errors?: readonly Readonly<{ field: string; rule: string }>[]
}>
export type LunaToolResult<T = unknown> = LunaToolSuccess<T> | LunaToolFailure

export type LunaExecutionContext = Readonly<{
  tenantId: string
  moduleId: 'petshop'
  conversationId: string
  customerAddress: string
  phoneNumberId: string
  sourceMessageId: string
  /** Server-owned ordered IDs admitted together by the Think inbox. */
  sourceMessageIds?: readonly string[]
  traceId: string
  executionMode: 'fixture' | 'staging' | 'production'
  actionIndex?: number
  nowMs?: number
}>

export type LunaProviderUsage = Readonly<{
  promptTokens: number
  completionTokens: number
}>

// Journaled with the model response (no prompt, credentials or callback token).
export type MuseStepReceipt = Readonly<{
  route:'muse'|'fallback'; attempts:number; deadlineMs:number;
  reason?:'timeout'|'budget'|'hook_unavailable'|'step_limit';
}>
export type MuseTurnMetrics = Readonly<{
  route:'muse'|'fallback'; museCalls:number; fallbackCalls:number;
  musePromptTokens:number; museCompletionTokens:number;
  fallbackPromptTokens:number; fallbackCompletionTokens:number;
  attemptedMuseSteps:number; fallbackReason?:MuseStepReceipt['reason'];
}>
export type LunaProviderResponse = Readonly<{
  content: string | null
  museStep?: MuseStepReceipt
  toolCalls: readonly LunaProviderToolCall[]
  usage: LunaProviderUsage
  rateLimit: Readonly<{
    remainingRequests: number | null
    remainingTokens: number | null
    resetRequests: string | null
    resetTokens: string | null
  }>
}>

export type LunaTurnResult = Readonly<{
  museMetrics?: MuseTurnMetrics
  status: 'replied' | 'awaiting_confirmation' | 'handoff' | 'quota_paused' | 'failed'
  reply: string | null
  proposalIds: readonly string[]
  committedOperationIds: readonly string[]
  traceId: string
  errorCode: string | null
  usage: Readonly<{
    modelCalls: number
    toolCalls: number
    promptTokens: number
    completionTokens: number
  }>
}>
