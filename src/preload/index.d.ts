import type { PmfOpsApi } from './index'

declare global {
  interface Window {
    pmfOps: PmfOpsApi
  }
}

export {}
