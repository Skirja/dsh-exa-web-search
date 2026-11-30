/**
 * Client half of the Exa web provider bundle.
 *
 * Registers one card in the Plugins settings list ("Built-in plugin settings")
 * that shows whether an Exa API key is configured and lets the user save or
 * remove it. The key goes to the credential store over Remote; this module never
 * receives the stored value back, only `configured`/`writable` state.
 */
window.__ModuleLoader__.load({
  id: 'dsh-exa-web-search',
  factory: require => {
    'use strict'

    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')
    const h = React.createElement

    /** Locale namespace for this card. */
    const NS = 'exa-web-search'

    /** Package name and row id, which together address this bundle's config slots. */
    const PACKAGE_NAME = 'dsh-exa-web-search'
    const ROW_ID = 'exa-web-search'

    /** Credential reference shared with the Host half. */
    const API_KEY_REF = 'EXA_API_KEY'

    /**
     * Card strings, English only. The bundle registers no additional UI language,
     * so installing it never changes the application's language.
     */
    const DICTIONARIES = {
      en: {
        title: 'Exa',
        description: 'Search and fetch through Exa, with a free keyless fallback.',
        summaryConfigured: 'API key configured',
        summaryMissing: 'Keyless mode',
        intro: 'Exa serves web search and page extraction. An API key raises the rate limit and enables the full REST API; without one, Exa runs on its free keyless rate limit over IPv4.',
        keyLabel: 'Exa API key',
        keyPlaceholder: 'Paste your Exa API key',
        keyHint: 'Stored as EXA_API_KEY in the credential store. It never enters plugin configuration.',
        statusConfigured: 'A key is configured.',
        statusMissing: 'No key is configured. Search and fetch use the keyless endpoint.',
        save: 'Save',
        saving: 'Saving…',
        loading: 'Loading…',
        saved: 'Key saved.',
        clear: 'Remove key',
        clearing: 'Removing…',
        cleared: 'Removed from the credential store. Exa falls back to keyless mode.',
        stillConfigured: 'Removed from the credential store. The environment still provides a key, so Exa keeps using it.',
        clearedUnreadable: 'Removed from the credential store. The current state could not be read.',
        emptyKey: 'Enter an API key first.',
        readOnly: 'This deployment stores credentials read-only.',
        loadFailed: "Couldn't read the credential state.",
        retry: 'Retry',
        unavailable: 'The credential store is not available in this deployment.',
      },
    }

    const styles = {
      card: { display: 'flex', flexDirection: 'column', gap: '10px', padding: '4px 0' },
      intro: { margin: 0, color: 'var(--dsw-alias-label-secondary)', fontSize: '12px', lineHeight: '1.6' },
      statusRow: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px' },
      dot: { width: '7px', height: '7px', borderRadius: '999px', flex: '0 0 auto' },
      statusText: { color: 'var(--dsw-alias-label-primary)' },
      sourceText: { color: 'var(--dsw-alias-label-secondary)' },
      row: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
      field: { display: 'flex', flexDirection: 'column', gap: '6px', width: '100%' },
      label: { fontSize: '12px', fontWeight: '600', color: 'var(--dsw-alias-label-primary)' },
      input: {
        width: '100%',
        boxSizing: 'border-box',
        padding: '7px 9px',
        borderRadius: '7px',
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-layer-2)',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
        fontSize: '13px',
      },
      button: {
        padding: '7px 12px',
        borderRadius: '7px',
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-layer-2)',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
        fontSize: '13px',
        cursor: 'pointer',
      },
      primaryButton: {
        padding: '7px 12px',
        borderRadius: '7px',
        border: '1px solid var(--dsw-alias-brand-primary)',
        background: 'var(--dsw-alias-brand-primary)',
        color: 'var(--dsw-alias-bg-base)',
        font: 'inherit',
        fontSize: '13px',
        fontWeight: '600',
        cursor: 'pointer',
      },
      disabledButton: { opacity: '0.55', cursor: 'default' },
      hint: { margin: 0, color: 'var(--dsw-alias-label-secondary)', fontSize: '11px', lineHeight: '1.5' },
      notice: { margin: 0, fontSize: '12px', lineHeight: '1.5' },
      summary: { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px' },
    }

    /**
     * Narrow a Remote response to a success flag plus a value or message.
     * @param {unknown} response - whatever the Remote returned.
     * @returns {{ ok: boolean, value?: unknown, error?: string }} the normalized outcome.
     */
    function unwrap(response) {
      if (response !== null && typeof response === 'object' && 'ok' in response) {
        if (response.ok === true) return { ok: true, value: response.value }
        const failure = response.error
        const message = failure !== null && typeof failure === 'object' && typeof failure.message === 'string'
          ? failure.message
          : typeof failure === 'string' ? failure : 'Remote call failed'
        return { ok: false, error: message }
      }
      return { ok: true, value: response }
    }

    /**
     * The card's form body. Hooks run before the summary early-return so the
     * credential state is shared by both presentations.
     * @param {{ api: object, translate: (key: string) => string, view?: string }} props - slot props.
     * @returns {import('react').ReactElement} the rendered card.
     */
    function ExaKeyCard(props) {
      const api = props.api
      const t = props.translate
      const [status, setStatus] = React.useState({ phase: 'loading' })
      const [draft, setDraft] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [notice, setNotice] = React.useState(undefined)

      const refresh = React.useCallback(async () => {
        const result = await api.describe()
        if (!result.ok) {
          const failed = { phase: 'failed', message: result.error }
          setStatus(failed)
          return failed
        }
        const view = result.value !== null && typeof result.value === 'object' ? result.value : {}
        const ready = {
          phase: 'ready',
          configured: view.configured === true,
          writable: view.writable !== false,
          ...typeof view.source === 'string' && view.source !== '' ? { source: view.source } : {},
        }
        setStatus(ready)
        return ready
      }, [api])

      React.useEffect(() => {
        void refresh()
        return props.subscribe === undefined ? undefined : props.subscribe(refresh)
      }, [props.subscribe, refresh])

      const save = async () => {
        const value = draft.trim()
        if (value === '') {
          setNotice({ kind: 'error', text: t('emptyKey') })
          return
        }
        setBusy(true)
        setNotice(undefined)
        try {
          const result = await api.setKey(value)
          if (!result.ok) {
            setNotice({ kind: 'error', text: result.error })
            return
          }
          setDraft('')
          setNotice({ kind: 'ok', text: t('saved') })
          await refresh()
        } catch (error) {
          setNotice({ kind: 'error', text: String(error?.message ?? error) })
        } finally {
          setBusy(false)
        }
      }

      const clear = async () => {
        setBusy(true)
        setNotice(undefined)
        try {
          const result = await api.clearKey()
          if (!result.ok) {
            setNotice({ kind: 'error', text: result.error })
            return
          }
          const next = await refresh()
          if (next?.phase !== 'ready') {
            // The state is unknown, so neither the keyless nor the environment
            // sentence is safe to show.
            setNotice({ kind: 'ok', text: t('clearedUnreadable') })
            return
          }
          setNotice({ kind: 'ok', text: next.configured === true ? t('stillConfigured') : t('cleared') })
        } catch (error) {
          setNotice({ kind: 'error', text: String(error?.message ?? error) })
        } finally {
          setBusy(false)
        }
      }

      if (props.view === 'summary') {
        // Loading and failure must not assert keyless mode: only a resolved state knows.
        if (status.phase !== 'ready') return h('span', { style: styles.summary }, '')
        return h('span', { style: styles.summary },
          status.configured === true ? t('summaryConfigured') : t('summaryMissing'))
      }

      if (status.phase === 'loading') {
        return h('p', { style: styles.hint }, t('loading'))
      }

      if (status.phase === 'failed') {
        return h('div', { style: styles.card },
          h('p', { style: { ...styles.notice, color: 'var(--dsw-alias-state-error-primary)' } },
            `${t('loadFailed')} ${status.message}`),
          h('div', { style: styles.row },
            h('button', { type: 'button', style: styles.button, onClick: () => { void refresh() } }, t('retry'))))
      }

      const configured = status.configured === true
      const writable = status.writable !== false
      const disabled = busy || !writable

      return h('div', { style: styles.card },
        h('p', { style: styles.intro }, t('intro')),
        h('div', { style: styles.statusRow },
          h('span', {
            style: { ...styles.dot, background: configured ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-state-idle-primary)' },
            'aria-hidden': 'true',
          }),
          h('span', { style: styles.statusText }, configured ? t('statusConfigured') : t('statusMissing')),
          configured && status.source !== undefined
            ? h('span', { style: styles.sourceText }, `(${status.source})`)
            : null),
        h('div', { style: styles.field },
          h('label', { style: styles.label, htmlFor: 'exa-web-search-key' }, t('keyLabel')),
          h('input', {
            id: 'exa-web-search-key',
            type: 'password',
            style: styles.input,
            value: draft,
            placeholder: t('keyPlaceholder'),
            autoComplete: 'off',
            spellCheck: false,
            disabled,
            onChange: event => { setDraft(event.target.value) },
            onKeyDown: event => {
              if (event.key === 'Enter' && !disabled) {
                event.preventDefault()
                void save()
              }
            },
          })),
        h('div', { style: styles.row },
          h('button', {
            type: 'button',
            style: { ...styles.primaryButton, ...disabled ? styles.disabledButton : {} },
            disabled,
            onClick: () => { void save() },
          }, busy ? t('saving') : t('save')),
          h('button', {
            type: 'button',
            style: { ...styles.button, ...disabled || !configured ? styles.disabledButton : {} },
            disabled: disabled || !configured,
            onClick: () => { void clear() },
          }, busy ? t('clearing') : t('clear'))),
        h('p', { style: styles.hint }, t('keyHint')),
        !writable ? h('p', { style: styles.hint }, t('readOnly')) : null,
        notice === undefined
          ? null
          : h('p', {
            style: {
              ...styles.notice,
              color: notice.kind === 'error' ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-state-success-primary)',
            },
          }, notice.text))
    }

    /**
     * Register the settings card and its dictionaries.
     * @param {object} ctx - Client plugin context.
     */
    function apply(ctx) {
      const credentials = ctx.remote?.credentials

      ctx.effect(() => ctx.locale.register(NS, 'en', DICTIONARIES.en), 'exa-web-search: english dictionary')

      /** Translate one key, always answering readable text even without a dictionary. */
      const translate = key => {
        try {
          const value = ctx.locale.bind(NS)(key)
          // A lookup miss echoes the key back; only a real translation is used.
          if (typeof value === 'string' && value !== '' && value !== key) return value
        } catch {
          // Fall through to the English dictionary below.
        }
        return DICTIONARIES.en[key] ?? key
      }

      const api = {
        /**
         * Read the credential state without exposing the stored value.
         * @returns {Promise<{ ok: boolean, value?: unknown, error?: string }>} the outcome.
         */
        async describe() {
          if (credentials === undefined) return { ok: false, error: translate('unavailable') }
          try {
            const response = unwrap(await credentials.describe([API_KEY_REF]))
            if (!response.ok) return response
            const views = response.value !== null && typeof response.value === 'object' ? response.value : {}
            return { ok: true, value: views[API_KEY_REF] ?? {} }
          } catch (error) {
            return { ok: false, error: String(error?.message ?? error) }
          }
        },
        /**
         * Store a new key.
         * @param {string} value - the non-empty key.
         * @returns {Promise<{ ok: boolean, error?: string }>} the outcome.
         */
        async setKey(value) {
          if (credentials === undefined) return { ok: false, error: translate('unavailable') }
          try {
            const response = unwrap(await credentials.set(API_KEY_REF, value))
            return response.ok ? { ok: true } : { ok: false, error: response.error }
          } catch (error) {
            return { ok: false, error: String(error?.message ?? error) }
          }
        },
        /**
         * Remove the stored key so the provider returns to keyless mode.
         * @returns {Promise<{ ok: boolean, error?: string }>} the outcome.
         */
        async clearKey() {
          if (credentials === undefined) return { ok: false, error: translate('unavailable') }
          try {
            const response = unwrap(await credentials.unset(API_KEY_REF))
            return response.ok ? { ok: true } : { ok: false, error: response.error }
          } catch (error) {
            return { ok: false, error: String(error?.message ?? error) }
          }
        },
      }

      // The Host announces every credential change, including one made in
      // another window, so the card never shows a stale state.
      const listeners = new Set()
      const subscribe = listener => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      }

      const cardProps = {
        api,
        subscribe,
        translate: key => translate(key),
      }

      ctx.effect(() => {
        if (typeof ctx.remote?.$on !== 'function') return () => {}
        let off
        try {
          // A composition without the forwarded-event face throws here; the card
          // must keep working without live refreshes rather than fail to load.
          off = ctx.remote.$on('credentials/reference-updated', ref => {
            if (ref !== API_KEY_REF) return
            for (const listener of listeners) {
              try {
                void listener()
              } catch {
                // One stale listener must not stop the others from refreshing.
              }
            }
          })
        } catch {
          return () => {}
        }
        return () => {
          try {
            off?.()
          } catch {
            // Disposal failures are not this plugin's to report.
          }
        }
      }, 'exa-web-search: credential invalidations')

      // A bundle's own settings belong on the bundle's page and on its row's
      // configure control — not in the built-in settings list, which the slot
      // catalog reserves for the shipped companion pages.
      ctx.effect(
        () => ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config',
          key: PACKAGE_NAME,
          inject: () => cardProps,
        }, ExaKeyCard)),
        'exa-web-search: bundle settings card',
      )

      ctx.effect(
        () => ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
          name: 'plugins.row.config',
          key: `${PACKAGE_NAME}#${ROW_ID}`,
          inject: () => cardProps,
        }, ExaKeyCard)),
        'exa-web-search: row settings card',
      )
    }

    exports.NS = NS
    exports.apply = apply
    exports.inject = ['slots', 'locale', 'remote', 'remote.credentials']
    exports.name = 'exa-web-search-client'
    return module.exports
  },
})
