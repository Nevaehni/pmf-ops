/// <reference types="vite/client" />
import type { PmfOpsApi } from '../../preload/index'

declare global {
  interface Window {
    pmfOps: PmfOpsApi
  }
}

export {}
