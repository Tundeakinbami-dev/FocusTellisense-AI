import { app } from 'electron'
import { ChildProcess, spawn } from 'child_process'
import { randomBytes, randomUUID } from 'crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { dirname, join, resolve } from 'path'

export interface BackendRuntimeStatus {
  running: boolean
  managedByElectron: boolean
  baseUrl: string
  lastError: string | null
}

interface ClientIdentity {
  userId: string
  clientToken: string
}

const DEFAULT_BACKEND_URL = 'http://127.0.0.1:8000'
const STARTUP_WAIT_ATTEMPTS = 25
const STARTUP_POLL_INTERVAL_MS = 200

function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost'
  } catch {
    return false
  }
}

function resolvePythonExecutable(backendDir: string): string {
  const configured = process.env.FOCUS_PYTHON_PATH?.trim()
  if (configured && existsSync(configured)) {
    return configured
  }

  const venvCandidates =
    process.platform === 'win32'
      ? [join(backendDir, '.venv', 'Scripts', 'python.exe')]
      : [join(backendDir, '.venv', 'bin', 'python'), join(backendDir, '.venv', 'bin', 'python3')]

  for (const candidate of venvCandidates) {
    if (existsSync(candidate)) {
      return candidate
    }
  }

  return process.platform === 'win32' ? 'python' : 'python3'
}

export function validateBackendUrl(rawUrl?: string): string {
  const candidate = (rawUrl || DEFAULT_BACKEND_URL).trim().replace(/\/+$/, '')
  try {
    const parsed = new URL(candidate)
    const isLoopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost'
    if (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && isLoopback)) {
      return parsed.origin
    }
  } catch {
    // Fallback to safe local URL
  }
  return DEFAULT_BACKEND_URL
}

export class BackendService {
  private childProcess: ChildProcess | null = null
  private managedByElectron = false
  private lastError: string | null = null
  private startPromise: Promise<BackendRuntimeStatus> | null = null
  private readonly identityPath: string
  private readonly identity: ClientIdentity
  private readonly backendDir: string

  constructor() {
    this.identityPath = join(app.getPath('userData'), 'health-client-identity.json')
    this.identity = this.loadOrCreateIdentity()
    this.backendDir = resolve(app.getAppPath(), 'focustellisense-health-api')
  }

  private loadOrCreateIdentity(): ClientIdentity {
    try {
      if (existsSync(this.identityPath)) {
        const parsed = JSON.parse(
          readFileSync(this.identityPath, 'utf-8')
        ) as Partial<ClientIdentity>
        if (
          typeof parsed.userId === 'string' &&
          parsed.userId.length >= 8 &&
          typeof parsed.clientToken === 'string' &&
          parsed.clientToken.length >= 16
        ) {
          return { userId: parsed.userId, clientToken: parsed.clientToken }
        }
      }
    } catch {
      // Recreate identity below
    }

    const fresh: ClientIdentity = {
      userId: `ft-${randomUUID()}`,
      clientToken: randomBytes(24).toString('hex')
    }
    try {
      const dir = dirname(this.identityPath)
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true })
      }
      writeFileSync(this.identityPath, JSON.stringify(fresh, null, 2), { mode: 0o600 })
    } catch (error) {
      console.error('[Backend] Failed to persist local client identity:', error)
    }
    return fresh
  }

  public async checkHealth(baseUrl = DEFAULT_BACKEND_URL): Promise<boolean> {
    try {
      const url = `${validateBackendUrl(baseUrl)}/healthz`
      const response = await fetch(url, {
        method: 'GET',
        signal: AbortSignal.timeout(1500)
      })
      return response.ok
    } catch {
      return false
    }
  }

  public async ensureStarted(): Promise<BackendRuntimeStatus> {
    if (this.startPromise) {
      return this.startPromise
    }

    this.startPromise = this.startInternal().finally(() => {
      this.startPromise = null
    })
    return this.startPromise
  }

  private async startInternal(): Promise<BackendRuntimeStatus> {
    const alreadyUp = await this.checkHealth(DEFAULT_BACKEND_URL)
    if (alreadyUp) {
      this.lastError = null
      return this.getStatus(true)
    }

    const entryFile = join(this.backendDir, 'app', 'main.py')
    if (!existsSync(entryFile)) {
      this.lastError = 'Health API directory not found locally.'
      return this.getStatus(false)
    }

    if (!this.childProcess || this.childProcess.killed) {
      const pythonCmd = resolvePythonExecutable(this.backendDir)
      this.lastError = null

      try {
        const proc = spawn(
          pythonCmd,
          ['-m', 'app.server', '--host', '127.0.0.1', '--port', '8000'],
          {
            cwd: this.backendDir,
            stdio: 'pipe',
            env: {
              ...process.env,
              FOCUS_BACKEND_TOKEN: this.identity.clientToken
            }
          }
        )

        this.childProcess = proc
        this.managedByElectron = true

        proc.on('error', (err) => {
          this.lastError = `Unable to start Python Health API (${pythonCmd}): ${err.message}`
          this.managedByElectron = false
          this.childProcess = null
        })

        proc.stderr?.on('data', (chunk: Buffer) => {
          const msg = chunk.toString('utf-8').trim()
          if (msg.includes('ModuleNotFoundError') || msg.includes('ImportError')) {
            this.lastError = msg.split('\n').slice(-1)[0] || msg
          }
        })

        proc.on('exit', (code) => {
          if (code !== null && code !== 0 && !this.lastError) {
            this.lastError = `Health API process exited unexpectedly (code ${code}).`
          }
          this.managedByElectron = false
          this.childProcess = null
        })
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : 'Failed to spawn Health API process.'
        this.managedByElectron = false
        this.childProcess = null
        return this.getStatus(false)
      }
    }

    for (let attempt = 0; attempt < STARTUP_WAIT_ATTEMPTS; attempt++) {
      if (await this.checkHealth(DEFAULT_BACKEND_URL)) {
        this.lastError = null
        return this.getStatus(true)
      }
      if (!this.childProcess) {
        break
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, STARTUP_POLL_INTERVAL_MS))
    }

    const running = await this.checkHealth(DEFAULT_BACKEND_URL)
    return this.getStatus(running)
  }

  public async getStatus(runningOverride?: boolean): Promise<BackendRuntimeStatus> {
    const running =
      runningOverride !== undefined ? runningOverride : await this.checkHealth(DEFAULT_BACKEND_URL)
    return {
      running,
      managedByElectron: this.managedByElectron,
      baseUrl: DEFAULT_BACKEND_URL,
      lastError: running ? null : this.lastError
    }
  }

  private async executeFetch<T>(url: string, method: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Focus-User-Id': this.identity.userId
    }
    if (this.managedByElectron) {
      headers['X-Focus-Client-Token'] = this.identity.clientToken
    }

    const response = await fetch(url, {
      method,
      headers,
      body: body !== undefined && method !== 'GET' ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000)
    })

    if (!response.ok) {
      let detail = `Health API error (${response.status})`
      try {
        const parsed = (await response.json()) as { detail?: string }
        if (parsed.detail) {
          detail = parsed.detail
        }
      } catch {
        // Ignore parse failure
      }
      throw new Error(detail)
    }

    return (await response.json()) as T
  }

  public async proxyRequest<T>(params: {
    baseUrl?: string
    path: string
    method?: string
    body?: unknown
  }): Promise<T> {
    const cleanPath = params.path.trim()
    if (!cleanPath.startsWith('/api/v1/') && cleanPath !== '/healthz') {
      throw new Error('Blocked unauthorized Health API path.')
    }

    const method = (params.method || 'GET').toUpperCase()
    if (!['GET', 'POST', 'PUT', 'DELETE'].includes(method)) {
      throw new Error('Unsupported HTTP method for Health API.')
    }

    const targetOrigin = validateBackendUrl(params.baseUrl)
    const url = `${targetOrigin}${cleanPath}`

    try {
      return await this.executeFetch<T>(url, method, params.body)
    } catch (caughtError) {
      // Only auto-start local loopback backend on transport failures, not HTTP API errors.
      const isTransportFailure = caughtError instanceof TypeError
      if (isTransportFailure && isLoopbackUrl(targetOrigin)) {
        const runtime = await this.ensureStarted()
        if (runtime.running) {
          return await this.executeFetch<T>(url, method, params.body)
        }
        if (runtime.lastError) {
          throw new Error(runtime.lastError, { cause: caughtError })
        }
      }
      throw caughtError
    }
  }

  public stop(): void {
    if (this.childProcess && !this.childProcess.killed) {
      this.childProcess.kill('SIGTERM')
      this.childProcess = null
      this.managedByElectron = false
    }
  }
}
