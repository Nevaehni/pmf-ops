// Imported first by main.tsx, so it runs before any store reads its keys at
// module scope. See shared/legacyIdentity.ts.
import { migrateStorageKeys } from '../../../shared/legacyIdentity'

migrateStorageKeys(window.localStorage, 'pmf-ops.')
