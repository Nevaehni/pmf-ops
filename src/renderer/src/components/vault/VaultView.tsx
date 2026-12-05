import { useEffect, useRef, useState } from 'react'
import { KeychainOnly } from './KeychainOnly'
import { SshKeyTools } from './SshKeyTools'
import { MasterPasswordPrompt } from '../settings/MasterPasswordPrompt'
import {
  Check,
  Circle,
  Copy,
  Eye,
  EyeOff,
  Fingerprint,
  KeyRound,
  Lock,
  Plus,
  ShieldCheck,
  Trash2,
  Unlock,
  ChevronDown,
  ExternalLink,
  Pencil
} from 'lucide-react'
import { useClickOutside } from '../../hooks/useClickOutside'
import { useVault, newField, bioBlockedReason } from '../../store/vault'
import { VaultReset } from './VaultReset'
import { PinInput } from './PinInput'
import { useBioRecheck } from '../../hooks/useBioRecheck'
import { toast } from '../../store/toast'
import { clsx } from '../../lib/format'
import { useApp } from '../../store/app'
import { useVpnEditRequest, vaultEntryIdsOf } from '../../store/vpnEditRequest'
import { t as translate, useT } from '../../lib/i18n'
import { Trans } from '../../lib/Trans'
import {
  VAULT_MIN_PASSWORD,
  vaultPinValid,
  VAULT_KIND_LABEL,
  VAULT_SECRET_LABEL,
  hiddenFieldsFor,
  vaultFieldsFor,
  isConnectionStringEntry,
  VAULT_CATEGORIES,
  VAULT_CREATABLE_KINDS,
  vpnEngineOf,
  type VaultEntry,
  type VaultKind
} from '../../../../shared/vault'
import type { Translate } from '../../../../shared/i18n'

/** Tunnels › VPN, where a VPN profile and its credentials are edited together. */
function openVpnProfiles(): void {
  useApp.getState().setTunnelsTab('vpn')
  useApp.getState().setActivity('tunnels')
}

/**
 * What each kind calls its fields. One entry shape serves every kind (see
 * VAULT_KIND_FIELDS), so a database's `url` is its host and a certificate's
 * `publicKey` is the certificate; the labels are where that is said.
 */
function fieldText(t: Translate, e: VaultEntry): {
  url: string
  urlPlaceholder: string
  username: string
  secret: string | null
  privateKey: string
  privateKeyPlaceholder: string
  publicKey: string
  publicKeyPlaceholder: string
} {
  const base = {
    url: t('vault.editor.url'),
    urlPlaceholder: 'https://…',
    username: t('vault.editor.username'),
    secret: null as string | null,
    privateKey: t('vault.editor.privateKey'),
    privateKeyPlaceholder: '-----BEGIN OPENSSH PRIVATE KEY-----\n…',
    publicKey: t('vault.editor.publicKey'),
    publicKeyPlaceholder: 'ssh-ed25519 AAAA… user@server'
  }
  switch (e.kind) {
    case 'database':
      return isConnectionStringEntry(e)
        ? { ...base, secret: t('vault.kindText.connectionString') }
        : { ...base, url: t('vault.kindText.host'), urlPlaceholder: 'db.example.com:5432' }
    case 'certificate':
      return {
        ...base,
        url: t('vault.kindText.domain'),
        urlPlaceholder: 'example.com',
        privateKeyPlaceholder: '-----BEGIN PRIVATE KEY-----\n…',
        publicKey: t('vault.kindText.certificate'),
        publicKeyPlaceholder: '-----BEGIN CERTIFICATE-----\n…'
      }
    case 'key':
      return { ...base, secret: t('vault.kindText.token') }
    case 'vpn': {
      const engine = vpnEngineOf(e)
      return {
        ...base,
        username: t('vault.kindText.vpnUsername'),
        secret: engine === 'frp' || engine === 'ngrok' ? t('vault.kindText.token') : t('vault.kindText.vpnPassword'),
        privateKey:
          engine === 'openvpn'
            ? t('vault.kindText.ovpnConfig')
            : engine === 'wireguard'
              ? t('vault.kindText.wgPrivateKey')
              : t('vault.kindText.vpnKey')
      }
    }
    default:
      return base
  }
}

// Which of the built-in fields each kind actually shows. The picker used to
// change nothing but an icon in the sidebar: every kind rendered URL, Username
// and Password, so a Note asked for a password and an API key had nowhere
// obvious to put the key. Name, tags, custom fields and notes are on every
// kind and are not listed here.
//
// Switching kind never deletes anything. A value typed under one kind is still
// stored, still searchable, and comes back if the kind is switched back — so
// this only decides what is on screen, which is the one thing it should decide.

function copy(label: string, value: string): void {
  if (!value) return
  window.pmfOps?.clipboard.write(value)
  toast(translate('vault.editor.copied', { label }))
}

export function VaultView(): React.JSX.Element {
  const t = useT()
  const exists = useVault((s) => s.exists)
  const unlocked = useVault((s) => s.unlocked)
  const refresh = useVault((s) => s.refresh)

  useEffect(() => {
    void refresh()
  }, [refresh])

  // The idle-timeout listener that used to live here moved to
  // `startVaultLockWatch` in store/vault.ts, mounted once at app level. It was
  // only ever wired while this view was on screen, so everywhere else the
  // "lock" left every decrypted entry in the store. A view is the wrong scope
  // for a rule about the whole renderer's memory.

  // `null` is "main has not answered yet", and it must not fall through to the
  // create screen. status() reaches safeStorage, which on macOS blocks on a
  // keychain prompt for as long as the user takes to answer it -- and for that
  // whole time a user with a full vault was being shown "Create vault" and two
  // empty password fields.
  if (exists === null) {
    return (
      <div className="main vault-gate">
        <div className="vault-gate-card">
          <div className="vault-gate-icon">
            <Lock size={26} />
          </div>
          <h2>{t('vault.gate.openingTitle')}</h2>
          <p className="faint">{t('vault.gate.openingBody')}</p>
        </div>
      </div>
    )
  }
  if (!exists) return <VaultGate mode="create" />
  if (!unlocked) return <VaultGate mode="unlock" />
  return <VaultBrowser />
}

// Create-master-password and unlock share a layout; only the copy and the
// action differ.
// What the platform actually calls it. Saying "Touch ID" on a Windows machine
// would be worse than saying nothing.
const BIO_LABEL: Record<string, string> = {
  'touch-id': 'Touch ID',
  'windows-hello': 'Windows Hello'
}

// 12, not 8. The vault file is the thing an attacker copies, and against a
// stolen file the master password's length is worth more than anything the
// unlock UI does. Only applies to passwords being chosen now — an existing
// vault is not forced to change on upgrade.
const MIN_PASSWORD = VAULT_MIN_PASSWORD

/**
 * One requirement, and whether it is met yet.
 *
 * The icon is not the only carrier: the row's text says the requirement in
 * words, so it reads the same to somebody who cannot tell the two colours
 * apart. `met` only ever turns a pending dot into a tick — nothing here goes
 * red, because a requirement not yet reached is not an error.
 */
function Rule({ met, children }: { met: boolean; children: React.ReactNode }): React.JSX.Element {
  return (
    <div className={clsx('vault-rule', met && 'met')}>
      {met ? <Check size={13} /> : <Circle size={13} />}
      <span>{children}</span>
    </div>
  )
}

function VaultGate({ mode }: { mode: 'create' | 'unlock' }): React.JSX.Element {
  const t = useT()
  const create = useVault((s) => s.create)
  const unlock = useVault((s) => s.unlock)
  const error = useVault((s) => s.error)
  const clearError = useVault((s) => s.clearError)
  const busy = useVault((s) => s.busy)
  const stage = useVault((s) => s.stage)
  const canResume = useVault((s) => s.windowsSession?.canResume === true)
  const continueWindowsSession = useVault((s) => s.continueWindowsSession)

  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [show, setShow] = useState(false)
  const [pinValue, setPinValue] = useState('')
  const [preferPassword, setPreferPassword] = useState(false)
  // Which way the last failed try went, so a PIN error is not followed by the
  // hint about master passwords.
  const [pinTried, setPinTried] = useState(false)
  const pinOn = useVault((s) => s.pin?.enabled === true && s.pin.available)
  const unlockWithPin = useVault((s) => s.unlockWithPin)
  const pinMode = mode === 'unlock' && pinOn && !preferPassword

  const bioAvailable = useVault((s) => s.bioAvailable)
  const bioEnabled = useVault((s) => s.bioEnabled)
  const bioKind = useVault((s) => s.bioKind)
  const refreshBiometrics = useVault((s) => s.refreshBiometrics)
  const unlockWithBiometrics = useVault((s) => s.unlockWithBiometrics)
  const canUseBio = mode === 'unlock' && bioAvailable && bioEnabled
  const bioBlocked = useVault(bioBlockedReason)

  useEffect(() => {
    void refreshBiometrics()
  }, [refreshBiometrics])

  // Fired automatically, but only here and only once, and the earlier refusal
  // to do it at all is worth keeping in view rather than deleting.
  //
  // The argument against was: a prompt that appears unbidden every time the app
  // opens trains people to touch the sensor without reading it, which is the
  // habit that makes a prompt worth phishing. That objection is about an
  // UNBIDDEN prompt. This one is not — it fires because the user navigated to
  // the Vault screen and found it locked, which is them asking to open the
  // vault. It never fires from the credential modal, never on app start, and
  // never anywhere else.
  //
  // Once per mount, guarded by a ref: cancelling must leave the password field
  // sitting there, not raise the sheet again. `promptTouchID` rejects on
  // cancel, `unlockWithBiometrics` swallows that into a failed result, and the
  // guard means neither can loop.
  const autoPrompted = useRef(false)
  const autoPrompt = useApp((s) => s.settings.vaultAutoBiometricPrompt)
  useBioRecheck(mode === 'unlock', () => {
    autoPrompted.current = false
    useVault.getState().clearError()
  })

  useEffect(() => {
    if (!canUseBio || !autoPrompt || autoPrompted.current || busy) return
    autoPrompted.current = true
    void unlockWithBiometrics()
  }, [canUseBio, autoPrompt, busy, unlockWithBiometrics])

  const creating = mode === 'create'
  // Secured and locked both land on this gate and both want the master
  // password, but they are not the same news. Locked means everything that
  // needs a vault credential has stopped; secured means only this screen has.
  // Telling someone their estate stopped being checked when it did not is the
  // kind of wrong that sends them looking for a fault.
  const secured = !creating && stage === 'secured'
  const mismatch = creating && confirm.length > 0 && password !== confirm
  const canSubmit = pinMode
    ? vaultPinValid(pinValue)
    : password.length >= (creating ? MIN_PASSWORD : 1) && !mismatch && (!creating || confirm.length > 0)

  const passwordRef = useRef<HTMLInputElement>(null)
  const pinRef = useRef<HTMLInputElement>(null)

  const submit = async (): Promise<void> => {
    if (!canSubmit || busy) return
    if (pinMode) {
      setPinTried(true)
      const ok = await unlockWithPin(pinValue)
      setPinValue('')
      if (ok) toast(t('vault.gate.unlocked'))
      else pinRef.current?.focus()
      return
    }
    setPinTried(false)
    const ok = creating ? await create(password) : await unlock(password)
    if (!ok) {
      // The only place this can be fixed is the field the user just typed in,
      // so put the cursor back in it with the attempt selected — the next
      // keystroke replaces it, and nobody has to work out where to try again.
      passwordRef.current?.select()
      passwordRef.current?.focus()
      return
    }
    setPassword('')
    setConfirm('')
    toast(creating ? t('vault.gate.created') : t('vault.gate.unlocked'))
  }

  return (
    <div className="main vault-gate">
      <div className="vault-gate-card">
        <div className="vault-gate-icon">{creating ? <ShieldCheck size={26} /> : <Lock size={26} />}</div>
        <h2>
          {creating
            ? t('vault.gate.createTitle')
            : secured
              ? t('vault.gate.securedTitle')
              : t('vault.gate.lockedTitle')}
        </h2>
        <p className="faint">
          {creating
            ? t('vault.gate.createBody')
            : secured
              ? t('vault.gate.securedBody')
              : t('vault.gate.lockedBody')}
        </p>

        {canResume && (
          <button className="btn primary" style={{ width: '100%', marginBottom: 10 }} onClick={() => void continueWindowsSession()}>
            {t('vault.gate.continueWindowsSession')}
          </button>
        )}

        {canUseBio && (
          <button
            className="btn primary"
            style={{ width: '100%', marginBottom: 10 }}
            disabled={busy}
            onClick={() => void unlockWithBiometrics()}
          >
            <Fingerprint size={15} />{' '}
            {t('vault.gate.unlockWith', { method: BIO_LABEL[bioKind] ?? t('vault.gate.biometrics') })}
          </button>
        )}

        {/* Set up for this vault, but not usable right now. Without this the
            button simply is not there, which reads as the feature having broken
            -- and the user is left guessing whether to wait for a prompt that
            is never coming. No BIO_LABEL here on purpose: biometricSupport()
            reports kind 'none' on every unavailable branch, so there is no
            honest name to use. */}
        {!creating && bioBlocked && (
          <div className="s-desc" style={{ marginBottom: 10, textAlign: 'left' }}>
            {t('vault.gate.bioBlocked', { reason: bioBlocked })}
          </div>
        )}

        {pinMode ? (
          <div className="row" style={{ gap: 6, marginTop: 4 }}>
            <PinInput
              ref={pinRef}
              autoFocus
              value={pinValue}
              onChange={(v) => {
                clearError()
                setPinValue(v)
              }}
              onEnter={() => void submit()}
            />
          </div>
        ) : (
        <div className="row" style={{ gap: 6, marginTop: 4 }}>
          <input
            className="input"
            ref={passwordRef}
            type={show ? 'text' : 'password'}
            autoFocus
            style={{ flex: 1 }}
            placeholder={
              creating ? t('vault.gate.passwordMin', { min: MIN_PASSWORD }) : t('vault.gate.password')
            }
            aria-describedby={creating ? 'vault-password-rules' : undefined}
            aria-invalid={creating && password.length > 0 && password.length < MIN_PASSWORD}
            value={password}
            onChange={(e) => {
              clearError()
              setPassword(e.target.value)
            }}
            onKeyDown={(e) => e.key === 'Enter' && void submit()}
          />
          <button
            className="icon-btn"
            title={show ? t('common.hide') : t('common.show')}
            onClick={() => setShow((v) => !v)}
          >
            {show ? <EyeOff size={16} /> : <Eye size={16} />}
          </button>
        </div>
        )}

        {mode === 'unlock' && pinOn && (
          <button
            className="btn sm ghost"
            style={{ marginTop: 6 }}
            onClick={() => {
              clearError()
              setPreferPassword((v) => !v)
            }}
          >
            {pinMode ? t('vault.pin.usePassword') : t('vault.pin.usePin')}
          </button>
        )}

        {/**
         * The requirement, while it is being typed against.
         *
         * It used to live in the placeholder and NOWHERE else — and a
         * placeholder disappears the moment there is a character in the field,
         * so the rule was visible only while it was impossible to have broken
         * it. Type six characters and the button is disabled with nothing on
         * screen saying why, which reads as the app being broken rather than
         * as a password being short.
         *
         * `aria-live` because this is the answer to "why can I not continue",
         * and a sighted user gets it by watching the line change.
         */}
        {creating && (
          <div
            id="vault-password-rules"
            className="vault-rules"
            aria-live="polite"
            style={{ marginTop: 8 }}
          >
            <Rule met={password.length >= MIN_PASSWORD}>
              {password.length > 0 && password.length < MIN_PASSWORD
                ? t('vault.gate.ruleLengthToGo', { min: MIN_PASSWORD, left: MIN_PASSWORD - password.length })
                : t('vault.gate.ruleLength', { min: MIN_PASSWORD })}
            </Rule>
            {/**
             * Shown once the password is long enough OR the confirmation has
             * been started, and not before — so it is not a pending rule
             * against a field nobody has reached yet.
             *
             * The first version showed it only when `confirm` had content, and
             * that left the original bug in place one step further along: with
             * twelve characters typed and the confirmation untouched, the
             * button was disabled and every visible rule was met. Confirming
             * IS a requirement, so it has to be on the list.
             */}
            {(confirm.length > 0 || password.length >= MIN_PASSWORD) && (
              <Rule met={confirm.length > 0 && password === confirm}>
                {confirm.length === 0 ? t('vault.gate.ruleConfirm') : t('vault.gate.ruleMatch')}
              </Rule>
            )}
          </div>
        )}

        {creating && (
          <input
            className="input"
            type={show ? 'text' : 'password'}
            style={{ width: '100%', marginTop: 6 }}
            placeholder={t('vault.gate.confirmPassword')}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void submit()}
          />
        )}

        {/* Said here because the create screen is where people look for it and
            do not find it: a fingerprint cannot open a vault that does not
            exist yet — enableBiometricUnlock stores the key already in memory,
            and until a master password derives one there is nothing to store.
            Without this line the absence reads as the feature being missing.
            Gated on bioAvailable so it is never a promise this machine cannot
            keep, which is the whole point of biometricSupport() reporting a
            reason instead of a boolean. */}
        {creating && bioAvailable && (
          <div className="s-desc" style={{ marginTop: 6 }}>
            {t('vault.gate.bioLater', { method: BIO_LABEL[bioKind] ?? t('vault.gate.biometric') })}
          </div>
        )}

        {mismatch && <div className="vault-error">{t('vault.gate.mismatch')}</div>}
        {error && <div className="vault-error">{error}</div>}
        {/* There is no reset link to offer, so say that plainly instead of
            leaving someone hunting for one. Caps lock is the usual culprit. */}
        {error && !creating && !pinMode && !pinTried && (
          <div className="s-desc" style={{ marginTop: 6 }}>
            {canUseBio
              ? t('vault.gate.wrongPasswordHintBio', { method: BIO_LABEL[bioKind] ?? t('vault.gate.biometrics') })
              : t('vault.gate.wrongPasswordHint')}
          </div>
        )}

        <button
          className="btn primary"
          style={{ width: '100%', marginTop: 10, justifyContent: 'center' }}
          disabled={!canSubmit || busy}
          onClick={() => void submit()}
        >
          {creating ? <ShieldCheck size={15} /> : <Unlock size={15} />}
          {creating ? t('vault.gate.createButton') : t('vault.gate.unlockButton')}
        </button>

        {/* Not on the secured screen until an unlock has failed. That screen
            belongs to someone who typed the password this session, so up front
            a delete button is only a footgun -- but typing a password this
            morning is no proof of remembering it this afternoon, and the hint
            above promises a way out "below" on every error. Hiding it here left
            Cmd+Q as the only route to it, and nothing said so.
            `onDone` is not cosmetic -- after a destroy `exists` flips false and
            this same component instance re-renders as mode="create", keeping
            its React state, so the create screen would arrive pre-filled with
            the forgotten password one click from becoming the new one. */}
        {!creating && (!secured || error) && (
          <VaultReset
            onDone={() => {
              setPassword('')
              setConfirm('')
            }}
          />
        )}
      </div>
    </div>
  )
}

// Remembers a decline so the offer is made once, not every unlock. A UI
// preference, so it lives with the UI rather than in the vault file.
const BIO_OFFER_DISMISSED = 'pmf-ops.vault.bioOfferDismissed'

// Offered right after a successful unlock, which is the one moment the value
// is obvious — the user has just typed a long password and is about to do it
// again tomorrow. A toggle in the toolbar is discoverable only by someone
// already looking for it, which is nobody.
function BiometricOffer(): React.JSX.Element | null {
  const t = useT()
  const bioAvailable = useVault((s) => s.bioAvailable)
  const bioEnabled = useVault((s) => s.bioEnabled)
  const bioKind = useVault((s) => s.bioKind)
  const setBiometrics = useVault((s) => s.setBiometrics)
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(BIO_OFFER_DISMISSED) === '1')

  if (!bioAvailable || bioEnabled || dismissed) return null
  const label = BIO_LABEL[bioKind] ?? t('vault.gate.biometrics')

  const decline = (): void => {
    localStorage.setItem(BIO_OFFER_DISMISSED, '1')
    setDismissed(true)
  }

  return (
    <div className="vault-bio-offer">
      <Fingerprint size={18} style={{ color: 'var(--accent-ink)', flexShrink: 0 }} />
      <div style={{ flex: 1 }}>
        <div className="s-title">{t('vault.bioOffer.title', { method: label })}</div>
        <div className="s-desc">
          {t('vault.bioOffer.intro', { method: label })}
          <br />
          <br />
          <Trans i18nKey="vault.bioOffer.session" values={{ method: label }} components={{ b: <b /> }} />
          <br />
          <Trans i18nKey="vault.bioOffer.persistent" components={{ b: <b /> }} />
        </div>
      </div>
      <button
        className="btn sm primary"
        onClick={() =>
          void setBiometrics(true, 'persistent').then(
            (ok) => ok && toast(t('vault.bioOffer.enabledPersistent', { method: label }), 'ok')
          )
        }
      >
        {t('vault.bioOffer.persistentButton')}
      </button>
      <button
        className="btn sm"
        onClick={() =>
          void setBiometrics(true, 'session').then(
            (ok) => ok && toast(t('vault.bioOffer.enabledSession', { method: label }), 'ok')
          )
        }
      >
        {t('vault.bioOffer.sessionButton')}
      </button>
      <button className="btn sm" onClick={decline}>
        {t('vault.bioOffer.notNow')}
      </button>
    </div>
  )
}

function VaultBrowser(): React.JSX.Element {
  const t = useT()
  const bioAvailable = useVault((s) => s.bioAvailable)
  const bioEnabled = useVault((s) => s.bioEnabled)
  const bioKind = useVault((s) => s.bioKind)
  const bioScope = useVault((s) => s.bioScope)
  const setBiometrics = useVault((s) => s.setBiometrics)
  const refreshBiometrics = useVault((s) => s.refreshBiometrics)

  useEffect(() => {
    void refreshBiometrics()
  }, [refreshBiometrics])

  const entries = useVault((s) => s.entries)
  const selectedId = useVault((s) => s.selectedId)
  const lock = useVault((s) => s.lock)
  const addEntry = useVault((s) => s.addEntry)
  const error = useVault((s) => s.error)
  const [changing, setChanging] = useState(false)
  const [askKeep, setAskKeep] = useState(false)

  const draftNew = useVault((s) => s.draftNew)
  const isNew = !!draftNew && draftNew.id === selectedId
  const entry = isNew ? draftNew : (entries.find((e) => e.id === selectedId) ?? null)

  return (
    <div className="main">
      <div className="viewbar">
        <KeyRound size={14} style={{ color: 'var(--accent-ink)' }} />
        <b>{t('vault.browser.title')}</b>
        <span className="server-meta">{t('vault.browser.entryCount', { count: entries.length })}</span>
        <span className="spacer" />
        {bioAvailable && (
          <button
            className={clsx('btn', 'sm', bioEnabled && 'active')}
            title={
              bioEnabled
                ? t('vault.browser.bioStopTitle', { method: BIO_LABEL[bioKind] ?? t('vault.gate.biometrics') })
                : t('vault.browser.bioStartTitle', { method: BIO_LABEL[bioKind] ?? t('vault.gate.biometrics') })
            }
            onClick={() => void setBiometrics(!bioEnabled)}
          >
            <Fingerprint size={13} />{' '}
            {t('vault.browser.bioState', {
              method: BIO_LABEL[bioKind] ?? t('vault.browser.biometricsLabel'),
              state: bioEnabled
                ? bioScope === 'persistent'
                  ? t('vault.browser.bioOnSaved')
                  : t('vault.browser.bioOnSession')
                : t('vault.browser.bioOff')
            })}
          </button>
        )}
        {/* The upgrade had no control at all: `persistent` was implemented,
            tested and reachable only by calling the store by hand, so a user who
            turned this on and then found the password prompt waiting after a
            restart had no way to say "no, keep it". */}
        {bioAvailable && bioEnabled && bioScope === 'session' && (
          <button
            className="btn sm"
            title={t('vault.browser.keepTitle', { method: BIO_LABEL[bioKind] ?? t('vault.gate.biometrics') })}
            // Keeping the key across restarts takes the master password.
            onClick={() => setAskKeep(true)}
          >
            {t('vault.browser.keep')}
          </button>
        )}
        <button className="btn sm" onClick={() => setChanging((v) => !v)}>
          {t('vault.browser.changePassword')}
        </button>
        <NewEntryMenu onPick={(k) => void addEntry(k)} />
        <button className="btn sm" onClick={() => void lock()}>
          <Lock size={13} /> {t('vault.browser.lock')}
        </button>
      </div>

      {askKeep && (
        <MasterPasswordPrompt
          title={t('vault.browser.keep')}
          subtitle={t('settings.masterPrompt.lastingWhy')}
          onSubmit={(pw) =>
            void setBiometrics(true, 'persistent', pw).then((ok) => {
              if (!ok) return
              setAskKeep(false)
              toast(t('vault.browser.keySaved'), 'ok')
            })
          }
          onClose={() => setAskKeep(false)}
        />
      )}
      <BiometricOffer />
      <KeychainOnly />

      {/* While the change-password form is open it shows the failure beside the
          field that caused it, so the same sentence is not also floated at the
          top of the view, away from anything that can act on it. */}
      {error && !changing && <div className="vault-error" style={{ margin: 12 }}>{error}</div>}
      {changing && <ChangePassword onDone={() => setChanging(false)} />}

      {entry ? (
        <EntryEditor key={entry.id} entry={entry} isNew={isNew} />
      ) : (
        <div className="faint" style={{ padding: 24, fontSize: 13 }}>
          <Trans i18nKey="vault.browser.empty" components={{ b: <b /> }} />
        </div>
      )}
    </div>
  )
}

function ChangePassword({ onDone }: { onDone: () => void }): React.JSX.Element {
  const t = useT()
  const changePassword = useVault((s) => s.changePassword)
  const clearError = useVault((s) => s.clearError)
  const error = useVault((s) => s.error)
  const busy = useVault((s) => s.busy)
  const bioEnabled = useVault((s) => s.bioEnabled)
  const bioKind = useVault((s) => s.bioKind)
  const pinOn = useVault((s) => s.pin?.enabled === true)
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const currentRef = useRef<HTMLInputElement>(null)

  const ready = !busy && current.length > 0 && next.length >= MIN_PASSWORD

  const close = (): void => {
    clearError()
    onDone()
  }

  const save = async (): Promise<void> => {
    if (!ready) return
    if (await changePassword(current, next)) {
      // Main turned PIN unlock off: the key it held was for the old password.
      toast(pinOn ? t('vault.changePassword.changedPinOff') : t('vault.changePassword.changed'), 'ok')
      void useVault.getState().refresh()
      close()
      return
    }
    // "Incorrect current password" is the only failure this form produces in
    // practice, and it is fixed in the field right here — so the cursor goes
    // back to it with the attempt selected rather than the user being told off
    // from somewhere else on the page.
    currentRef.current?.select()
    currentRef.current?.focus()
  }

  return (
    <div className="vault-panel">
      <div className="row" style={{ gap: 6 }}>
        <input
          className="input"
          ref={currentRef}
          type="password"
          autoFocus
          placeholder={t('vault.changePassword.current')}
          value={current}
          onChange={(e) => {
            clearError()
            setCurrent(e.target.value)
          }}
          onKeyDown={(e) => e.key === 'Enter' && void save()}
        />
        <input
          className="input"
          type="password"
          placeholder={t('vault.changePassword.next', { min: MIN_PASSWORD })}
          value={next}
          onChange={(e) => {
            clearError()
            setNext(e.target.value)
          }}
          onKeyDown={(e) => e.key === 'Enter' && void save()}
        />
        <button className="btn primary sm" disabled={!ready} onClick={() => void save()}>
          {t('common.save')}
        </button>
        <button className="btn sm" onClick={close}>
          {t('common.cancel')}
        </button>
      </div>
      {error && <div className="vault-error">{error}</div>}
      <div className="faint" style={{ fontSize: 11, marginTop: 6 }}>
        {bioEnabled
          ? t('vault.changePassword.noteBio', { method: BIO_LABEL[bioKind] ?? t('vault.changePassword.biometric') })
          : t('vault.changePassword.note')}
      </div>
    </div>
  )
}

/**
 * One entry, edited as a draft.
 *
 * Every keystroke used to save, so a typo in a password was the stored
 * password the moment it was typed. Now nothing is written until Save, and
 * Cancel puts the entry back as it was. A new entry exists only here until it
 * is saved, and its secrets are shown while they are being typed.
 */
function EntryEditor({ entry: saved, isNew }: { entry: VaultEntry; isNew: boolean }): React.JSX.Element {
  const t = useT()
  const update = useVault((s) => s.updateEntry)
  const create = useVault((s) => s.createEntry)
  const remove = useVault((s) => s.deleteEntry)
  const discardNew = useVault((s) => s.discardNewEntry)
  const [entry, setEntry] = useState<VaultEntry>(saved)
  const [saving, setSaving] = useState(false)
  const dirty = isNew || JSON.stringify(entry) !== JSON.stringify(saved)
  // Shown while creating; hidden by default on a saved entry.
  const [revealed, setRevealed] = useState<Record<string, boolean>>(isNew ? { __privkey: true, __pw: true } : {})
  // What is typed, kept apart from the parsed list. Showing the list back
  // re-joined it on every keystroke, so "prod," became "prod" and a second tag
  // could never be started. Per entry because the editor is keyed by id.
  const [tagsDraft, setTagsDraft] = useState<string | null>(null)

  const set = (patch: Partial<VaultEntry>): void => setEntry((e) => ({ ...e, ...patch }))
  const cancel = (): void => {
    if (isNew) discardNew()
    else {
      setEntry(saved)
      setTagsDraft(null)
    }
  }
  const save = async (): Promise<void> => {
    setSaving(true)
    try {
      if (isNew) {
        const { id: _draftId, createdAt: _c, updatedAt: _u, ...rest } = entry
        void _draftId
        void _c
        void _u
        const id = await create(entry.kind, rest)
        if (id) {
          discardNew()
          useVault.getState().select(id)
          toast(t('vault.editor.saved', { name: entry.name || t('vault.editor.untitled') }), 'ok')
        }
      } else {
        await update(saved.id, entry)
        toast(t('vault.editor.saved', { name: entry.name || t('vault.editor.untitled') }), 'ok')
      }
    } finally {
      setSaving(false)
    }
  }
  const toggle = (id: string): void => setRevealed((r) => ({ ...r, [id]: !r[id] }))

  const setField = (id: string, patch: Partial<(typeof entry.fields)[number]>): void =>
    set({ fields: entry.fields.map((f) => (f.id === id ? { ...f, ...patch } : f)) })

  const workspaces = useApp((s) => s.workspaces)
  const shown = vaultFieldsFor(entry)
  const text = fieldText(t, entry)
  const isVpn = entry.kind === 'vpn'
  const engine = vpnEngineOf(entry)
  // The profile these credentials belong to, so the note can open its editor.
  const vpnProfile = useApp((s) =>
    isVpn ? s.vpns.find((v) => vaultEntryIdsOf(v.spec).includes(entry.id)) : undefined
  )

  // A value that belongs to a field this kind does not show is still stored and
  // still searchable, but it is now invisible — so say so rather than let it
  // look lost.
  const hiddenWithValue = hiddenFieldsFor(entry)

  return (
    <div className="vault-editor">
      <div className="row" style={{ gap: 8 }}>
        <input
          className="input"
          style={{ flex: 1, fontWeight: 600 }}
          value={entry.name}
          placeholder={t('vault.editor.namePlaceholder')}
          onChange={(e) => set({ name: e.target.value })}
        />
        {/* A VPN profile's entry is the profile's: it cannot become a Login
            without the profile losing its credentials, so its kind is shown,
            not offered. */}
        <select
          className="input"
          value={entry.kind}
          disabled={isVpn}
          title={isVpn ? t('vault.vpn.kindFixed') : undefined}
          onChange={(e) => set({ kind: e.target.value as VaultKind })}
        >
          {isVpn ? (
            <option value="vpn">
              {VAULT_KIND_LABEL.vpn}
              {engine ? ` · ${VPN_ENGINE_NAME[engine]}` : ''}
            </option>
          ) : (
            VAULT_CATEGORIES.filter((c) => c.kinds.some((k) => VAULT_CREATABLE_KINDS.includes(k))).map((c) => (
              <optgroup key={c.id} label={t(`vault.category.${c.id}`)}>
                {c.kinds
                  .filter((k) => VAULT_CREATABLE_KINDS.includes(k))
                  .map((k) => (
                    <option key={k} value={k}>
                      {VAULT_KIND_LABEL[k]}
                    </option>
                  ))}
              </optgroup>
            ))
          )}
        </select>
        <div className="vault-field-tools">
        {!isNew && (
        <button
          className="btn sm danger"
          title={t('vault.editor.deleteTitle')}
          onClick={() => {
            // Same question the sidebar asks. Two delete paths that disagree
            // about whether this is confirmable is worse than either.
            if (
              !window.confirm(t('vault.entry.confirmDelete', { name: entry.name }))
            ) {
              return
            }
            remove(entry.id)
            toast(t('vault.editor.deleted', { name: entry.name }))
          }}
        >
          <Trash2 size={13} />
        </button>
        )}
        </div>
      </div>

      {isVpn && (
        <div className="vault-vpn-note">
          <ShieldCheck size={16} aria-hidden />
          <span>{t('vault.vpn.note')}</span>
          {vpnProfile ? (
            <button
              type="button"
              className="btn sm"
              onClick={() => {
                useVpnEditRequest.getState().request(vpnProfile.id)
                openVpnProfiles()
              }}
            >
              <Pencil size={12} aria-hidden />
              {t('vault.vpn.edit')}
            </button>
          ) : (
            <button type="button" className="btn sm" onClick={openVpnProfiles}>
              {t('vault.vpn.open')}
              <ExternalLink size={12} aria-hidden />
            </button>
          )}
        </div>
      )}

      {shown.url && !isVpn && (
        <Row label={text.url} value={entry.url} onChange={(v) => set({ url: v })} placeholder={text.urlPlaceholder} />
      )}
      {shown.username && (!isVpn || !!entry.username) && (
        <Row label={text.username} value={entry.username} onChange={(v) => set({ username: v })} />
      )}
      {isVpn && !!entry.privateKey && (
        // Read here, edited with the profile: the profile also holds what was
        // parsed from it (server, port, protocol), and the two must change
        // together.
        <Multiline
          label={text.privateKey}
          value={entry.privateKey}
          onChange={() => {}}
          readOnly
          secret
          revealed={!!revealed.__privkey}
          onReveal={() => toggle('__privkey')}
        />
      )}
      {shown.keys && !isVpn && (
        <>
          {entry.kind === 'sshkey' && (
          <SshKeyTools
            entryId={saved.id}
            canExport={!isNew && !dirty}
            hasPrivateKey={!!entry.privateKey}
            onKey={(k) => {
              set({ privateKey: k.privateKey, publicKey: k.publicKey, ...(k.passphrase !== undefined ? { password: k.passphrase } : {}) })
              setRevealed((r) => ({ ...r, __privkey: isNew }))
            }}
          />
          )}
          <Multiline
            label={text.privateKey}
            value={entry.privateKey ?? ''}
            onChange={(v) => set({ privateKey: v })}
            placeholder={text.privateKeyPlaceholder}
            secret
            revealed={!!revealed.__privkey}
            onReveal={() => toggle('__privkey')}
          />
          <Multiline
            label={text.publicKey}
            value={entry.publicKey ?? ''}
            onChange={(v) => set({ publicKey: v })}
            placeholder={text.publicKeyPlaceholder}
          />
        </>
      )}
      {shown.secret && (!isVpn || !!entry.password) && (
        <Row
          label={text.secret ?? VAULT_SECRET_LABEL[shown.secret]}
          value={entry.password}
          onChange={(v) => set({ password: v })}
          secret
          revealed={!!revealed.__pw}
          onReveal={() => toggle('__pw')}
        />
      )}
      <div className="vault-field">
        <span className="vault-label">{t('vault.editor.workspace')}</span>
        <div className="row" style={{ gap: 6 }}>
          <select
            className="input"
            style={{ flex: 1, minWidth: 0 }}
            value={entry.workspaceId ?? ''}
            onChange={(e) => set({ workspaceId: e.target.value || undefined })}
          >
            <option value="">{t('vault.editor.sharedOption')}</option>
            {workspaces.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
          <div className="vault-field-tools" aria-hidden />
        </div>
      </div>

      <Row
        label={t('vault.editor.tags')}
        value={tagsDraft ?? entry.tags.join(', ')}
        onChange={(v) => {
          setTagsDraft(v)
          set({ tags: v.split(',').map((t) => t.trim()).filter(Boolean) })
        }}
        placeholder="prod, aws"
      />

      {hiddenWithValue.length > 0 && (
        <div className="s-desc" style={{ marginTop: 8 }}>
          {t('vault.editor.hiddenFields', {
            fields: hiddenWithValue.join(' and '),
            kind: VAULT_KIND_LABEL[entry.kind].toLowerCase()
          })}
        </div>
      )}

      <div className="vault-section-title">
        {t('vault.editor.customFields')}
        <button className="btn sm" onClick={() => set({ fields: [...entry.fields, newField()] })}>
          <Plus size={13} /> {t('vault.editor.addField')}
        </button>
      </div>

      {entry.fields.map((f) => (
        <div className="row" key={f.id} style={{ gap: 6 }}>
          <input
            className="input"
            style={{ width: 170 }}
            placeholder={t('vault.editor.fieldKey')}
            value={f.key}
            onChange={(e) => setField(f.id, { key: e.target.value })}
          />
          <input
            className="input"
            style={{ flex: 1 }}
            placeholder={t('vault.editor.fieldValue')}
            type={f.secret && !revealed[f.id] ? 'password' : 'text'}
            value={f.value}
            onChange={(e) => setField(f.id, { value: e.target.value })}
          />
          <button
            className="icon-btn sm"
            title={f.secret ? t('vault.editor.markedSecret') : t('vault.editor.markSecret')}
            onClick={() => setField(f.id, { secret: !f.secret })}
          >
            {f.secret ? <Lock size={14} /> : <Unlock size={14} />}
          </button>
          {f.secret && (
            <button className="icon-btn sm" title={t('vault.editor.reveal')} onClick={() => toggle(f.id)}>
              {revealed[f.id] ? <EyeOff size={14} /> : <Eye size={14} />}
            </button>
          )}
          <button
            className="icon-btn sm"
            title={t('vault.editor.copyValue')}
            onClick={() => copy(f.key || t('vault.editor.valueLabel'), f.value)}
          >
            <Copy size={14} />
          </button>
          <button
            className="icon-btn sm"
            title={t('vault.editor.removeField')}
            onClick={() => set({ fields: entry.fields.filter((x) => x.id !== f.id) })}
          >
            <Trash2 size={14} />
          </button>
        </div>
      ))}

      <div className="vault-section-title">{t('vault.editor.notes')}</div>
      <textarea
        className="textarea"
        style={{ width: '100%', minHeight: 90 }}
        value={entry.notes}
        spellCheck={false}
        onChange={(e) => set({ notes: e.target.value })}
      />

      {!isNew && (
        <div className="faint" style={{ fontSize: 11 }}>
          {t('vault.editor.updated', { when: new Date(saved.updatedAt).toLocaleString() })}
        </div>
      )}

      <div className="vault-editor-actions">
        {dirty && !isNew && <span className="faint">{t('vault.editor.unsaved')}</span>}
        <span className="spacer" />
        <button className="btn sm" disabled={!dirty || saving} onClick={cancel}>
          {t('common.cancel')}
        </button>
        <button className="btn sm primary" disabled={!dirty || saving} onClick={() => void save()}>
          {isNew ? t('vault.editor.create') : t('common.save')}
        </button>
      </div>
    </div>
  )
}

const VPN_ENGINE_NAME: Record<string, string> = {
  openvpn: 'OpenVPN',
  wireguard: 'WireGuard',
  frp: 'frp',
  tailscale: 'Tailscale',
  ngrok: 'ngrok'
}

/**
 * "New entry", as a menu of what can be stored, grouped as the sidebar is.
 * It used to make a Login, and the type had to be found afterwards in a
 * select. A VPN profile is not made here: it is imported in Tunnels › VPN,
 * which is what ties its credentials to it, so the menu says that and goes.
 */
function NewEntryMenu({ onPick }: { onPick: (kind: VaultKind) => void }): React.JSX.Element {
  const t = useT()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useClickOutside(ref, () => setOpen(false), open)
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])
  return (
    <div className="vault-new" ref={ref}>
      <button className="btn sm" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Plus size={13} /> {t('vault.browser.newEntry')}
        <ChevronDown size={12} aria-hidden />
      </button>
      {open && (
        <div className="vault-new-menu" role="menu">
          {VAULT_CATEGORIES.map((c) => (
            <div key={c.id} className="vault-new-group">
              <div className="vault-new-group-label">{t(`vault.category.${c.id}`)}</div>
              {c.kinds.map((k) =>
                VAULT_CREATABLE_KINDS.includes(k) ? (
                  <button
                    key={k}
                    type="button"
                    role="menuitem"
                    className="vault-new-item"
                    onClick={() => {
                      setOpen(false)
                      onPick(k)
                    }}
                  >
                    <span className="vault-new-item-title">{VAULT_KIND_LABEL[k]}</span>
                    <span className="vault-new-item-desc">{t(`vault.kindDesc.${k}`)}</span>
                  </button>
                ) : (
                  <button
                    key={k}
                    type="button"
                    role="menuitem"
                    className="vault-new-item"
                    onClick={() => {
                      setOpen(false)
                      openVpnProfiles()
                    }}
                  >
                    <span className="vault-new-item-title">
                      {VAULT_KIND_LABEL[k]} <ExternalLink size={11} aria-hidden />
                    </span>
                    <span className="vault-new-item-desc">{t('vault.kindDesc.vpn')}</span>
                  </button>
                )
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// PEM material is many lines long and unusable in a single-line input, which
// is why storing the key itself was never practical before.
function Multiline({
  label,
  value,
  onChange,
  placeholder,
  secret,
  revealed,
  onReveal,
  readOnly
}: {
  label: string
  value: string
  onChange: (v: string) => void
  placeholder?: string
  secret?: boolean
  revealed?: boolean
  onReveal?: () => void
  readOnly?: boolean
}): React.JSX.Element {
  const t = useT()
  const masked = secret && !revealed && value.length > 0
  return (
    <div className="vault-field">
      <span className="vault-label">{label}</span>
      <div className="row" style={{ gap: 6, alignItems: 'flex-start' }}>
      <textarea
        className="input mono"
        style={{ flex: 1, minWidth: 0, minHeight: 96, resize: 'vertical', lineHeight: 1.4 }}
        spellCheck={false}
        placeholder={placeholder}
        // A revealed key is shown verbatim; a hidden one shows its shape, so
        // you can tell an entry holds a key without exposing it on screen.
        value={masked ? t('vault.editor.linesHidden', { count: value.split('\n').length }) : value}
        readOnly={masked || readOnly}
        onChange={(e) => onChange(e.target.value)}
      />
      <div className="vault-field-tools">
        {secret && (
          <button className="icon-btn sm" title={t('vault.editor.reveal')} onClick={onReveal}>
            {revealed ? <EyeOff size={14} /> : <Eye size={14} />}
          </button>
        )}
        <button className="icon-btn sm" title={t('vault.editor.copyLabel', { label: label.toLowerCase() })} onClick={() => copy(label, value)}>
          <Copy size={14} />
        </button>
      </div>
      </div>
    </div>
  )
}

function Row({
  label,
  value,
  onChange,
  placeholder,
  secret,
  revealed,
  onReveal
}: {
  label: string
  value: string
  onChange: (v: string) => void
  placeholder?: string
  secret?: boolean
  revealed?: boolean
  onReveal?: () => void
}): React.JSX.Element {
  const t = useT()
  return (
    <div className="vault-field">
      <span className="vault-label">{label}</span>
      <div className="row" style={{ gap: 6 }}>
      <input
        className="input"
        style={{ flex: 1, minWidth: 0 }}
        type={secret && !revealed ? 'password' : 'text'}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <div className="vault-field-tools">
        {secret && (
          <button className="icon-btn sm" title={t('vault.editor.reveal')} onClick={onReveal}>
            {revealed ? <EyeOff size={14} /> : <Eye size={14} />}
          </button>
        )}
        <button className="icon-btn sm" title={t('vault.editor.copyLabel', { label: label.toLowerCase() })} onClick={() => copy(label, value)}>
          <Copy size={14} />
        </button>
      </div>
      </div>
    </div>
  )
}
