import { z } from 'zod'
import * as S from './schemas.ts'
import { TurnCommittedEvent } from '@agora/contracts'

/** Every documented operation. The tests compare this list with the routes the app really has. */
interface Operation {
  method: 'get' | 'post' | 'delete'
  path: string
  summary: string
  tag: 'Auth' | 'Brain' | 'Sessions' | 'Stage' | 'Providers' | 'MCP' | 'System'
  query?: Record<string, { schema: z.ZodType; description: string }>
  headers?: Record<string, { schema: z.ZodType; description: string }>
  body?: keyof typeof SCHEMAS
  response: keyof typeof SCHEMAS | 'events' | 'openapi' | 'frame'
  /** Needs the session cookie and the matching CSRF header. */
  guarded?: boolean
  errors?: number[]
}

const SCHEMAS = {
  Error: S.ErrorBody,
  Health: S.Health,
  AuthStatus: S.AuthStatus,
  PairRequest: S.PairBody,
  AuthGrant: S.AuthGrant,
  BrainOverview: S.Overview,
  BrainAtlas: S.Atlas,
  ConceptDetail: S.ConceptDetail,
  VoidRequest: S.VoidBody,
  VoidResult: S.VoidResult,
  SessionList: S.SessionList,
  InquiryRequest: S.InquiryBody,
  InquiryResult: S.InquiryResult,
  SessionDetail: S.SessionDetail,
  ActionRequest: S.ActionBody,
  ActionReceipt: S.ActionReceipt,
  SubmissionRequest: S.SubmissionBody,
  SubmissionResult: S.SubmissionResult,
  TurnCommittedEvent,
  StatusEvent: S.StatusEvent,
  ProviderList: S.ProviderList,
  SelectProviderRequest: S.SelectBody,
  SelectedProvider: S.Selected,
  McpGrantList: S.GrantList,
  McpGrantRequest: S.GrantBody,
  McpGrantCreated: S.GrantCreated,
  McpMuteRequest: S.MuteBody,
  McpGrantChanged: S.GrantChanged,
  VideoUnlockRequest: S.VideoUnlockBody,
  VideoUnlockResult: S.VideoUnlockResult,
  RecallCalibration: S.Calibration,
}

export const OPERATIONS: readonly Operation[] = [
  { method: 'get', path: '/api/health', tag: 'System', summary: 'Version, database and active provider', response: 'Health' },
  { method: 'get', path: '/api/openapi.json', tag: 'System', summary: 'This document', response: 'openapi' },
  { method: 'get', path: '/api/auth/status', tag: 'Auth', summary: 'Whether this browser is paired', response: 'AuthStatus' },
  { method: 'post', path: '/api/auth/pair', tag: 'Auth', summary: 'Pair this browser with the secret the daemon printed', body: 'PairRequest', response: 'AuthGrant', errors: [400, 401, 429] },
  { method: 'post', path: '/api/auth/bootstrap', tag: 'Auth', summary: 'Pair without a secret, on loopback in development only', response: 'AuthGrant', errors: [403] },
  { method: 'get', path: '/api/brain/overview', tag: 'Brain', summary: 'Goals, sessions and how much is due', response: 'BrainOverview' },
  { method: 'get', path: '/api/brain/atlas', tag: 'Brain', summary: 'Every concept with its level, links and place in a goal', query: { goalId: { schema: z.string(), description: 'Defaults to the goal of the latest session.' } }, response: 'BrainAtlas', errors: [404] },
  { method: 'get', path: '/api/brain/concepts/{conceptId}', tag: 'Brain', summary: 'One concept and all evidence about it', response: 'ConceptDetail', errors: [404] },
  { method: 'post', path: '/api/brain/evidence/{eventId}/void', tag: 'Brain', summary: 'Dispute one event. The original stays on record', body: 'VoidRequest', response: 'VoidResult', guarded: true, errors: [400, 404, 409] },
  { method: 'get', path: '/api/brain/calibration', tag: 'Brain', summary: 'How well pre-review recall forecasts matched what was recalled: Brier score against a fixed-interval baseline, ECE and reliability bins. All null until recall reviews exist', response: 'RecallCalibration' },
  { method: 'get', path: '/api/sessions', tag: 'Sessions', summary: 'All sessions, latest first', response: 'SessionList' },
  { method: 'post', path: '/api/inquiries', tag: 'Sessions', summary: 'Open a goal, or turn a topic into one, and get the first question', body: 'InquiryRequest', response: 'InquiryResult', guarded: true, errors: [400, 404, 409, 503] },
  { method: 'get', path: '/api/sessions/{sessionId}', tag: 'Sessions', summary: 'One session with its transcript', response: 'SessionDetail', errors: [404] },
  { method: 'post', path: '/api/sessions/{sessionId}/actions', tag: 'Sessions', summary: 'Record one action on the open Stage', body: 'ActionRequest', response: 'ActionReceipt', guarded: true, errors: [400, 404, 409] },
  { method: 'post', path: '/api/sessions/{sessionId}/submissions', tag: 'Sessions', summary: 'Answer the open question or send a command. Repeating a requestId returns the first result', body: 'SubmissionRequest', response: 'SubmissionResult', guarded: true, errors: [400, 404, 409] },
  { method: 'post', path: '/api/sessions/{sessionId}/video/unlock', tag: 'Sessions', summary: 'Lock a prediction on a checkpoint clip and receive the rest of it. Nothing after the checkpoint is sent before this', body: 'VideoUnlockRequest', response: 'VideoUnlockResult', guarded: true, errors: [400, 404, 409] },
  {
    method: 'get',
    path: '/api/sessions/{sessionId}/events',
    tag: 'Sessions',
    summary: 'Committed turns after a cursor, then live turns and grading status',
    query: { cursor: { schema: z.int().nonnegative(), description: 'Send turns after this cursor. Defaults to 0.' } },
    headers: { 'Last-Event-ID': { schema: z.string(), description: 'Sent by a browser that reconnects. Wins over `cursor`.' } },
    response: 'events',
    errors: [404],
  },
  {
    method: 'get',
    path: '/api/stage/frame/{hash}',
    tag: 'Stage',
    summary: 'The sandboxed frame document of one verified declarative scene, with its strict Content-Security-Policy as a response header and a fresh style nonce per response',
    query: {
      mount: { schema: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), description: 'Mount id the host will expect in the frame\'s hello. Generated when omitted.' },
      challenge: { schema: z.string().regex(/^[0-9a-f]{32}$/), description: '128-bit mount challenge the host will expect in the frame\'s hello. Generated when omitted.' },
    },
    response: 'frame',
    errors: [400, 404],
  },
  { method: 'get', path: '/api/providers', tag: 'Providers', summary: 'Installed models and what each can do', response: 'ProviderList' },
  { method: 'post', path: '/api/providers/select', tag: 'Providers', summary: 'Choose the model that grades written answers and outlines courses', body: 'SelectProviderRequest', response: 'SelectedProvider', guarded: true, errors: [400, 404, 409] },
  { method: 'get', path: '/api/mcp/grants', tag: 'MCP', summary: 'External agents that may connect, what each may do, and the socket they use. Tokens and their hashes are never included', response: 'McpGrantList' },
  { method: 'post', path: '/api/mcp/grants', tag: 'MCP', summary: 'Let one external agent connect. The token in the answer is shown only this once', body: 'McpGrantRequest', response: 'McpGrantCreated', guarded: true, errors: [400] },
  { method: 'post', path: '/api/mcp/grants/{grantId}/mute', tag: 'MCP', summary: 'Pause or resume one connection', body: 'McpMuteRequest', response: 'McpGrantChanged', guarded: true, errors: [400, 404, 409] },
  { method: 'delete', path: '/api/mcp/grants/{grantId}', tag: 'MCP', summary: 'Revoke one connection for good, from its next request on. It stays in the list', response: 'McpGrantChanged', guarded: true, errors: [404] },
]

const ERROR_TEXT: Record<number, string> = {
  400: 'The request is malformed',
  401: 'Not paired, or a wrong secret',
  403: 'Wrong CSRF token, Host or Origin, or not allowed here',
  404: 'No such thing',
  409: 'The state has moved on, or the request id was used for something else',
  429: 'Too many attempts',
  503: 'The chosen model could not do this',
}

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` })
const json = (name: string) => ({ 'application/json': { schema: ref(name) } })
const inline = (schema: z.ZodType) => {
  const { $schema: _, ...rest } = z.toJSONSchema(schema)
  return rest
}

function operation(o: Operation) {
  const parameters = [
    ...[...o.path.matchAll(/\{(\w+)\}/g)].map(([, name]) => ({ name, in: 'path', required: true, schema: { type: 'string' } })),
    ...Object.entries(o.query ?? {}).map(([name, p]) => ({ name, in: 'query', required: false, description: p.description, schema: inline(p.schema) })),
    ...Object.entries(o.headers ?? {}).map(([name, p]) => ({ name, in: 'header', required: false, description: p.description, schema: inline(p.schema) })),
  ]
  const content =
    o.response === 'events'
      ? {
          'text/event-stream': {
            schema: { type: 'string' },
            example: 'id: 12\nevent: TurnCommitted\ndata: {"type":"TurnCommitted","cursor":12}\n\nevent: status\ndata: {"phase":"grading","requestId":"r1"}\n\n',
          },
        }
      : o.response === 'openapi'
        ? { 'application/json': { schema: { type: 'object' } } }
        : o.response === 'frame'
          ? { 'text/html': { schema: { type: 'string' } } }
          : json(o.response)
  const failures = [...new Set([...(o.errors ?? []), ...(o.guarded ? [401] : []), 403])].sort()
  return {
    operationId: o.path.replace(/^\/api\//, '').replace(/[{}]/g, '').replace(/[^a-zA-Z]+(\w)/g, (_, c: string) => c.toUpperCase()) + o.method[0]!.toUpperCase() + o.method.slice(1),
    tags: [o.tag],
    summary: o.summary,
    ...(parameters.length > 0 ? { parameters } : {}),
    ...(o.body ? { requestBody: { required: true, content: json(o.body) } } : {}),
    ...(o.guarded ? { security: [{ session: [], csrf: [] }] } : {}),
    responses: {
      200: {
        description:
          o.response === 'events'
            ? 'Each `TurnCommitted` carries a TurnCommittedEvent, each `status` a StatusEvent.'
            : o.response === 'frame'
              ? 'The frame document. Served with `Content-Security-Policy` (script pinned by hash, style by nonce, no network, `frame-ancestors` the app origin), `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff` and a locked-down `Permissions-Policy`.'
              : 'Success',
        content,
        ...(o.response === 'frame'
          ? {
              headers: Object.fromEntries(
                ['Content-Security-Policy', 'Referrer-Policy', 'X-Content-Type-Options', 'Permissions-Policy'].map((name) => [name, { schema: { type: 'string' } }]),
              ),
            }
          : {}),
      },
      ...Object.fromEntries(failures.map((code) => [code, { description: ERROR_TEXT[code], content: json('Error') }])),
    },
  }
}

export function openApiDocument(version: string): Record<string, unknown> {
  const registry = z.registry<{ id: string }>()
  for (const [id, schema] of Object.entries(SCHEMAS)) registry.add(schema, { id })
  const { schemas } = z.toJSONSchema(registry, { uri: (id) => `#/components/schemas/${id}`, unrepresentable: 'any' })
  const paths: Record<string, Record<string, unknown>> = {}
  for (const o of OPERATIONS) (paths[o.path] ??= {})[o.method] = operation(o)
  return {
    openapi: '3.1.0',
    info: {
      title: 'Agorá daemon',
      version,
      description: 'Local API of one learner\'s Brain. It listens on 127.0.0.1 only and accepts only loopback Host and Origin headers.',
    },
    servers: [{ url: 'http://127.0.0.1:4190' }],
    tags: ['System', 'Auth', 'Brain', 'Sessions', 'Stage', 'Providers', 'MCP'].map((name) => ({ name })),
    paths,
    components: {
      schemas: Object.fromEntries(
        Object.entries(schemas).map(([id, { $schema: _, $id: __, ...schema }]) => [id, schema]),
      ),
      securitySchemes: {
        session: { type: 'apiKey', in: 'cookie', name: 'agora_session' },
        csrf: { type: 'apiKey', in: 'header', name: 'X-Agora-CSRF' },
      },
    },
  }
}
