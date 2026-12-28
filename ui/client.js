/**
 * Client half of dsh-layers-hippocampus (dsh.client, platform "web").
 *
 * Hard rules, because a broken client entry aborts the whole Web boot
 * ("web boot: N entries did not activate"):
 *
 *   1. Module scope does nothing but hand a factory to the module loader.
 *   2. The factory never throws: a missing `react` yields an inert plugin.
 *   3. `apply` never throws: every slot registration is isolated, and a slot we
 *      cannot fill is skipped — the Host keeps working, the panel just doesn't
 *      appear.
 *   4. Registrations use `ctx.slots.inject(name, () => register(...))`.
 *   5. Rendering data comes from the Host's JSON routes; the browser cannot call
 *      agent tools.
 *
 * Surfaces: sidebar icon + main panel (stats, SVG storage ring, force graph) and
 * a settings section. The graph is a *cached* projection: the panel asks for at
 * most `config.graphMaxEdges` edges and never sorts client-side.
 */

/* v1.13.1 scope fix */
(function bootstrapHippocampusClient() {
  'use strict';

  const loader = typeof window === 'object' ? window.__ModuleLoader__ : undefined;
  if (!loader || typeof loader.load !== 'function') return;

  loader.load({
    id: 'dsh-layers-hippocampus',
    factory(require) {
      let React = null;
      try {
        React = require('react');
      } catch (error) {
        React = null;
      }
      if (!React || typeof React.createElement !== 'function') {
        return { inject: [], apply() {} };
      }
      const h = React.createElement;

      // v1.10.28 (UI 阶段 0) —— 视觉 token + 按钮四态。
      //
      // 现场体检（2026-12-05，session-8d8bc7a6 的方案）：client.js 里 8 档字号、6 档圆角、
      // 8 档间距、9 种手调灰，且 hover 0 处、focus-visible 0 处 —— 因为全部是内联 style，
      // 而内联 style 无法表达 :hover / :focus-visible / @container。所以视觉优化的第一步
      // 不是调颜色，而是补一层 CSS；这里只做**最小可用**的一层：
      //   - token（尺寸/字号/圆角/字体/语义色）挂在 .mem-ui 上；
      //   - 各 surface 用 display:contents 包一层 .mem-ui，不改变宿主布局；
      //   - 按钮补齐 hover / active / focus-visible / disabled 四态。
      // 阶段 1+（labelStyle 拆分、三级卡片、图谱 currentColor）另做。
      const MEM_UI_CSS = String.raw`
.mem-ui { display: contents; }
/* 内容型 surface（主栏/抽屉/设置）需要一个真实盒子才能做容器查询；
   侧栏图标仍用 display:contents，不改变宿主布局。 */
.mem-ui--box { display: block; width: 100%; min-width: 0; container-type: inline-size; }
.mem-statgrid {
  display: grid;
  gap: var(--mem-4);
  grid-template-columns: repeat(4, minmax(0, 1fr));
}
@container (max-width: 480px) {
  .mem-statgrid { grid-template-columns: repeat(2, 1fr); }
  .mem-hide-narrow { display: none; }
  /* v1.10.39（设置页 P2）：设置页导轨在窄容器里横过来，不再占 148px 竖条。 */
  .mem-settings-nav {
    flex: 0 0 auto !important;
    width: auto !important;
    flex-direction: row !important;
    align-self: auto !important;
    max-height: none !important;
    overflow-x: auto;
    overflow-y: hidden;
    padding-right: 0;
  }
}
.mem-ui {
  --mem-1: 2px; --mem-2: 4px; --mem-3: 6px; --mem-4: 8px; --mem-5: 12px; --mem-6: 16px;
  --mem-fs-caption: 11px; --mem-fs-sm: 12px; --mem-fs-body: 13px; --mem-fs-title: 16px; --mem-fs-display: 20px;
  --mem-r-sm: 6px; --mem-r-md: 8px; --mem-r-lg: 12px; --mem-r-pill: 999px;
  --mem-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --mem-raised: var(--dsh-surface-raised, rgba(127,127,127,0.08));
  --mem-sunken: var(--dsh-surface, rgba(127,127,127,0.04));
  --mem-line:   var(--dsh-border-subtle, rgba(127,127,127,0.22));
  --mem-text:   var(--dsh-text-primary, currentColor);
  --mem-muted:  var(--dsh-text-muted, rgba(127,127,127,0.9));
  --mem-accent: var(--dsh-accent, #4f8cff);
  --mem-ok:     var(--dsh-success, #38a169);
  --mem-warn:   var(--dsh-warning, #d99b2b);
  --mem-danger: var(--dsh-danger, #d9534f);
  --mem-focus:  color-mix(in oklab, var(--mem-accent) 70%, transparent);
}
.mem-ui button:not([disabled]) {
  transition: background-color .12s ease-out, border-color .12s ease-out, transform .06s ease-out;
}
.mem-ui button:hover:not([disabled]) {
  border-color: var(--mem-accent) !important;
  background: var(--mem-sunken) !important;
}
.mem-ui button:active:not([disabled]) { transform: translateY(.5px); }
.mem-ui button:focus-visible { outline: 2px solid var(--mem-focus); outline-offset: 1px; }
/* v1.10.44（设置页 P2）：被报错点名的控件短暂高亮，配合滚动定位。 */
.mem-setting-hit { outline: 2px solid var(--mem-danger); outline-offset: 2px; border-radius: var(--mem-r-sm); }
/* v1.11.6（P9）：字段级红字——错误直接挂在出错的控件下面，而不是只停在顶部横幅。 */
.mem-setting-invalid { outline: 1px solid var(--mem-danger); outline-offset: 2px; border-radius: var(--mem-r-sm); }
.mem-field-error { margin-top: 4px; color: var(--mem-danger); font-size: var(--mem-fs-caption); line-height: 1.4; }
@media (prefers-reduced-motion: reduce) {
  .mem-ui button { transition: none !important; }
  /* v1.10.35 (UI 阶段 4): all three animations (glow pulse, graph reveal, button
     transitions) respect the OS preference, not just the ones we remembered to list. */
  .mem-ui *, .mem-ui *::before, .mem-ui *::after {
    animation-duration: 0.001ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.001ms !important;
    scroll-behavior: auto !important;
  }
}
`;
      let memUiStyleInstalled = false;
      /** Idempotent, never throws (hard rule 2: the factory must not break the Web boot). */
      function ensureMemUiStyles() {
        if (memUiStyleInstalled) return;
        try {
          if (typeof document === 'undefined' || !document.head || typeof document.createElement !== 'function') return;
          if (document.querySelector('style[data-mem-ui]')) {
            memUiStyleInstalled = true;
            return;
          }
          const style = document.createElement('style');
          style.setAttribute('data-mem-ui', '');
          style.textContent = MEM_UI_CSS;
          document.head.appendChild(style);
          memUiStyleInstalled = true;
        } catch {
          /* styles are cosmetic: a failure must not stop the panel */
        }
      }

      /** Wrap a surface so the CSS scope exists without changing the host's layout. */
      const memSurface = (Component, { box = false } = {}) =>
        function MemUiSurface(props) {
          ensureMemUiStyles();
          return h('div', { className: box ? 'mem-ui mem-ui--box' : 'mem-ui' }, h(Component, props));
        };


      const API = {
        stats: '/api/hippocampus/stats',
        config: '/api/hippocampus/config',
        // v1.11.14 (P8.2): the machine-readable editable-key description.
        configSchema: '/api/hippocampus/config/schema',
        graph: '/api/hippocampus/graph',
        retry: '/api/hippocampus/retry',
        transfer: '/api/hippocampus/transfer',
        // Per-memory projection: the human-initiated 移动到… entry point.
        memories: '/api/hippocampus/memories',
        trust: '/api/hippocampus/trust',
        // Global store selector: list the physical stores (v1.9.3 name).
        stores: '/api/hippocampus/stores',
        // Deprecated mirror kept so the API-key/route parity check and any older
        // bundle keep talking to the same handler.
        spaces: '/api/hippocampus/spaces',
        // v1.9.0: read-only layered view (which directory each layer means).
        layers: '/api/hippocampus/layers',
        // Escape hatch: reset a wedged rollover/handoff state.
        sessionReset: '/api/hippocampus/session/reset',
        // v1.9.15: handoff → 「续接」(open a new conversation that continues it).
        handoff: '/api/hippocampus/handoff',
        // Settings page: install the GitHub Orchestrator through the Host manager.
        orchestratorInstall: '/api/hippocampus/orchestrator/install',
        // v1.13.0: first-run "收录本会话".
        ingestSession: '/api/hippocampus/ingest-session',
        ingestSessions: '/api/hippocampus/ingest-sessions',
        work: '/api/hippocampus/work',
        conflictReview: '/api/hippocampus/conflict-review',
        // v1.7.4: recent recall/capture events, used only to light up the graph.
        activity: '/api/hippocampus/activity',
      };
      const POLL_MS = 3000;
      /** Fallback ring budget (MB) when the Host has not sent the config yet. */
      const DEFAULT_BUDGET_MB = 50;

      /**
       * Panel ↔ settings bus. Saving the form must refresh the panel *now*, not
       * on the next 3s poll — and the two components are separate slot entries,
       * so they cannot share React state.
       */
      const bus = new EventTarget();
      /**
       * v1.9.14: the tag rail lives in the drawer's head, the tag GRAPH lives inside the
       * panel. They are siblings in the DOM today, but the rail must still drive the
       * panel's own search — otherwise it is a second, decorative tag list ("it looks
       * nothing like the original"). One module store + the bus, same pattern as
       * `spaceStore`, keeps the two independent of React tree shape.
       */
      const tagFocusStore = { tag: null };
      const announce = (type) => {
        try {
          bus.dispatchEvent(new Event(type));
        } catch {
          // An event with no listeners must never break the caller.
        }
      };

      // ---- global active space (SpaceSelector) ------------------------------
      //
      // The SELECTED space is app-global state: the panel slot and the settings
      // slot are separate registrations and cannot share React state, so one
      // module-level store + the bus is the single source of truth. Every read
      // hook appends `?space=<id>` and the backend routes the request to that
      // physical store (routing isolation), so no view can blend two spaces.
      const spaceStore = { current: 'default' };      const DEFAULT_SPACE_ID = 'default';
      function getActiveSpace() {
        return spaceStore.current || DEFAULT_SPACE_ID;
      }
      function setActiveSpace(spaceId) {
        const next = typeof spaceId === 'string' && spaceId.trim() ? spaceId.trim() : DEFAULT_SPACE_ID;
        if (next === spaceStore.current) return;
        spaceStore.current = next;
        announce('space-changed');
      }
      /** Friendly label for the selector; unknown ids stay verbatim (no invention). */
      function spaceLabel(spaceId) {
        const id = String(spaceId ?? '');
        if (id === DEFAULT_SPACE_ID) return '默认空间';
        if (id === 'work' || id === 'workspace') return '工作空间';
        if (id === 'private' || id === 'personal') return '私人空间';
        if (id === 'global') return '全局空间';
        return id;
      }

      /**
       * Client mirror of the server's dataDir Fail-Fast rules. The server remains
       * the authority (it throws MEM_E_MIGRATION_PATH / MEM_E_MIGRATION_TARGET_BUSY);
       * this only stops an obviously invalid submit before the request. Physical
       * storage migration is COMPLETELY separate from business-data transfer: no
       * event ids, no copy/cut here.
       */
      function migrationPathProblem({ from, to } = {}) {
        const target = typeof to === 'string' ? to.trim() : '';
        if (!target) return '目标路径不能为空';
        const absolute = /^([A-Za-z]:[\\/]|\\\\|\/)/.test(target);
        if (!absolute) return '必须是绝对路径（例如 D:\\dsh-memory-data）';
        const norm = (value) => value.replace(/[\\/]+/g, '\\').replace(/\\+$/, '').toLowerCase();
        const source = norm(String(from ?? ''));
        const next = norm(target);
        if (source && next === source) return '目标不能等于当前数据目录';
        if (source && next.startsWith(source + '\\')) return '目标不能位于当前数据目录内部';
        if (/^[a-z]:\\?$/.test(next)) return '不能使用磁盘根目录';
        return null;
      }

      /** Routes the active space into every read route (stats/graph/memories). */
      function withSpace(url) {
        const id = getActiveSpace();
        return `${url}${url.includes('?') ? '&' : '?'}space=${encodeURIComponent(id)}`;
      }

      // ---- space creation: capability handshake + human-readable failures ----
      //
      // Root cause of the field incident (`MEM_E_SPACES: HTTP 404`): a NEW client
      // bundle talked to an OLD host process that did not serve /spaces yet. Two
      // defences, BOTH in code:
      //   1. capability handshake from /stats.capabilities.spaces -> do not call a
      //      route the host does not advertise (prevents the 404 entirely);
      //   2. if it still happens (stale cache, proxy, old host with no capability
      //      field), map the failure to human copy — a raw "HTTP 404" NEVER
      //      reaches the user.
      const CLIENT_SPACE_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

      /** { available, reason } from the stats payload's capability handshake. */
      function spaceCreateAvailable(payload) {
        const caps = payload && payload.capabilities;
        if (!caps || typeof caps !== 'object' || caps.spaces !== true) {
          return {
            available: false,
            reason: '当前宿主版本不支持新建空间（旧版本或未重载插件）。请重启 DSH 后重试；创建功能需要新版宿主半边路由。',
          };
        }
        return { available: true, reason: null };
      }

      /**
       * v1.5.6: DELETE is a versioned sub-capability. An old host advertises
       * spaces:true but has no delete route, so the button must stay hidden — sending
       * the request to an old host is what produced the misleading "空间已存在".
       */
      function spaceDeleteAvailable(payload) {
        const caps = payload && payload.capabilities;
        return Boolean(caps && typeof caps === 'object' && caps.spaces === true && caps.spacesDelete === true);
      }

      /**
       * The ONE user-facing error mapper for space operations. Every branch returns
       * a complete sentence; codes are diagnostics, never the visible message.
       */
      function describeSpaceError(error, httpStatus, operation = 'create') {
        const prefix = operation === 'delete' ? '删除失败：' : '创建失败：';
        const code = (error && error.code) || '';
        const message = (error && error.message) || '';
        if (code === 'MEM_E_SPACE_INVALID') {
          const details = (error && error.details) || {};
          if (details.reason === 'conflict') return `${prefix}空间「${details.spaceId ?? ''}」已存在，请换一个名称`;
          if (details.reason === 'reserved') {
            return operation === 'delete' ? `${prefix}该空间不可删除或名称属于系统保留` : `${prefix}该名称是系统保留名，请换一个`;
          }
          // No raw English validator text either: the server message is diagnostics.
          return `${prefix}空间名称无效——需以小写字母/数字开头，只能含 a-z 0-9 . _ -（最长 64）`;
        }
        if (code === 'MEM_E_NOT_FOUND') return `${prefix}空间不存在或已被删除`;
        if (code === 'MEM_E_FEATURE_DISABLED') return `${prefix}当前宿主未启用多空间（需安装 dsh-orchestrator）`;
        if (code === 'MEM_E_NOT_READY') return `${prefix}记忆引擎尚未就绪，请稍后重试`;
        if (code === 'MEM_E_REQUIRE_USER_CONSENT') return `${prefix}该操作需要用户明确授权`;
        // Route missing / version mismatch / transport failure: friendly fallback,
        // never the raw `MEM_E_SPACES: HTTP 404`.
        if (
          httpStatus === 404 ||
          code === 'MEM_E_SPACES' ||
          code === 'MEM_E_NETWORK' ||
          /HTTP\s*404/i.test(message) ||
          /not found/i.test(message)
        ) {
          return `${prefix}底层引擎未响应，请检查版本或联系架构师`;
        }
        return `${prefix}${message || '未知错误'}，请稍后重试或联系架构师`;
      }

      /** Subscribe to the global space selector; returns the selected id. */
      function useActiveSpace() {
        const [space, setSpace] = React.useState(getActiveSpace());
        React.useEffect(() => {
          const onChange = () => setSpace(getActiveSpace());
          bus.addEventListener('space-changed', onChange);
          return () => bus.removeEventListener('space-changed', onChange);
        }, []);
        return space;
      }

      // ---- data --------------------------------------------------------------

      // v1.11.8 (P8.1): ONE request per URL. The panel and the settings page mount
      // at the same time; without this, each surface polled the same route on its own
      // schedule. In-flight calls are shared, and a GET result stays fresh for
      // GET_CACHE_MS so a burst of mounts collapses into one round trip.
      const GET_CACHE_MS = 750;
      const getCache = new Map(); // url -> { at, value, pending }
      function getJson(url, init) {
        const isGet = !init || !init.method || String(init.method).toUpperCase() === 'GET';
        if (!isGet) return fetchJson(url, init);
        const now = Date.now();
        const hit = getCache.get(url);
        if (hit) {
          if (hit.pending) return hit.pending;
          if (now - hit.at < GET_CACHE_MS) return Promise.resolve(hit.value);
        }
        const pending = fetchJson(url, init).then((value) => {
          getCache.set(url, { at: Date.now(), value });
          return value;
        }).catch((error) => {
          getCache.delete(url);
          throw error;
        });
        getCache.set(url, { at: now, pending });
        return pending;
      }
      async function fetchJson(url, init) {
        const response = await fetch(url, { credentials: 'same-origin', ...init });
        let body = null;
        let hasJson = false;
        try {
          body = await response.json();
          hasJson = true;
        } catch (error) {
          // A 404 from the Host router has NO body: keep it distinguishable from
          // a JSON error, otherwise the retry policy cannot tell "route not
          // mounted yet" from "protocol violation".
          body = null;
          hasJson = false;
        }
        return { status: response.status, body, hasJson };
      }

      /** Explicit `failed` budget: after this many short retries the UI asks the human. */
      const FAILED_RETRIES = 5;
      /** A bodiless 404 is retried until this deadline (10 minutes), then it fails. */
      const BOOT_MAX_WAIT_MS = 10 * 60_000;
      const BACKOFF_CAP_MS = 5000;
      const FAILED_DELAY_MS = 1200;

      /**
       * The ONE retry decision, pure so it can be unit-tested. It never looks at
       * the HTTP status: `state` is the protocol. A bodiless response (404 from
       * the Host before the plugin's routes are mounted) is treated as "booting"
       * with exponential backoff up to BOOT_MAX_WAIT_MS — never as a hard error
       * after a handful of tries, which is exactly the bug this replaces.
       */
      function decideRetry({ hasJson, state, status, miss, elapsedMs }) {
        if (hasJson && state === 'ready') {
          return { kind: 'ready', delay: POLL_MS, miss: 0, attempts: 0 };
        }
        if (!hasJson || state === undefined || state === null) {
          if (elapsedMs >= BOOT_MAX_WAIT_MS) {
            return {
              kind: 'failed',
              delay: 0,
              miss,
              attempts: miss,
              gaveUp: true,
              error: {
                code: 'MEM_E_BOOT_TIMEOUT',
                message: `路由在 ${Math.round(elapsedMs / 1000)}s 内仍未就绪（最后一次 HTTP ${status}）`,
              },
            };
          }
          const nextMiss = miss + 1;
          return {
            kind: 'pending',
            delay: Math.min(1000 * 2 ** Math.min(nextMiss - 1, 3), BACKOFF_CAP_MS),
            miss: nextMiss,
            attempts: nextMiss,
          };
        }
        if (state === 'migrating') {
          // Background data-dir migration: long wait; the panel renders progress.
          return { kind: 'pending', delay: 1500, miss: 0, attempts: 0, migrating: true };
        }
        if (state === 'pending' || state === 'in_progress') {
          return { kind: 'pending', delay: 2000, miss: 0, attempts: 0 };
        }
        if (state === 'failed') {
          const nextMiss = miss + 1;
          const gaveUp = nextMiss >= FAILED_RETRIES;
          return { kind: 'failed', delay: gaveUp ? 0 : FAILED_DELAY_MS, miss: nextMiss, gaveUp, attempts: nextMiss };
        }
        // Unknown state: do not spin, do not die — keep booting with backoff.
        const nextMiss = miss + 1;
        return {
          kind: 'pending',
          delay: Math.min(1000 * 2 ** Math.min(nextMiss - 1, 3), BACKOFF_CAP_MS),
          miss: nextMiss,
          attempts: nextMiss,
        };
      }

      /**
       * The handshake consumer. Reads /stats, hands the raw shape to decideRetry,
       * and mirrors the decision into UI state. No HTTP status branching here.
       */
      function useMemoryStats(spaceId = DEFAULT_SPACE_ID) {
        const [state, setState] = React.useState({
          loading: true,
          payload: null,
          error: null,
          state: 'pending',
          gaveUp: false,
          attempts: 0,
        });
        const bootAtRef = React.useRef(Date.now());
        // Tracks the served dataDir: a background migration changes it without a
        // config POST, so the settings page and graph must be told to refetch.
        const dataDirRef = React.useRef(null);

        React.useEffect(() => {
          let alive = true;
          let inFlight = false;
          let miss = 0;
          let timer = null;

          const schedule = (ms) => {
            if (!alive) return;
            if (timer) clearTimeout(timer);
            timer = setTimeout(tick, ms);
          };

          const tick = async () => {
            if (!alive || inFlight) return;
            // v1.11.8 (P8.1): no network while the tab is hidden; resume on the next tick.
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
              schedule(POLL_MS);
              return;
            }
            inFlight = true;
            let nextDelay = POLL_MS;
            try {
              const { status, body, hasJson } = await getJson(`${API.stats}?space=${encodeURIComponent(spaceId || DEFAULT_SPACE_ID)}`);
              if (!alive) return;
              const decision = decideRetry({
                hasJson,
                state: body && body.state,
                status,
                miss,
                elapsedMs: Date.now() - bootAtRef.current,
              });
              miss = decision.miss;
              if (decision.kind === 'ready') {
                const servedDir = (body && body.config && body.config.dataDir) || null;
                if (dataDirRef.current !== null && servedDir !== dataDirRef.current) {
                  // Migration finished in the background: refresh config + graph.
                  announce('config-changed');
                }
                dataDirRef.current = servedDir;
                setState({ loading: false, payload: body, error: null, state: 'ready', gaveUp: false, attempts: 0 });
              } else if (decision.kind === 'pending') {
                const reported = hasJson && body.state ? body.state : 'pending';
                setState((prev) => ({
                  loading: false,
                  payload: hasJson ? body : prev.payload,
                  error: null,
                  state: reported,
                  gaveUp: false,
                  attempts: decision.attempts,
                }));
              } else {
                setState({
                  loading: false,
                  payload: hasJson ? body : null,
                  error: decision.error || (body && body.error) || { code: 'MEM_E_NETWORK', message: `HTTP ${status}` },
                  state: 'failed',
                  gaveUp: decision.gaveUp === true,
                  attempts: decision.attempts,
                });
              }
              nextDelay = decision.delay;
            } catch (error) {
              if (!alive) return;
              const elapsedMs = Date.now() - bootAtRef.current;
              if (elapsedMs < BOOT_MAX_WAIT_MS) {
                miss += 1;
                setState((prev) => ({ ...prev, loading: false, state: 'pending', gaveUp: false, attempts: miss, error: null }));
                nextDelay = Math.min(1000 * 2 ** Math.min(miss - 1, 3), BACKOFF_CAP_MS);
              } else {
                setState({
                  loading: false,
                  payload: null,
                  error: { code: 'MEM_E_NETWORK', message: String((error && error.message) || error) },
                  state: 'failed',
                  gaveUp: true,
                  attempts: miss,
                });
                nextDelay = 0;
              }
            } finally {
              inFlight = false;
              if (alive && nextDelay > 0) schedule(nextDelay);
            }
          };

          const reconnect = () => {
            bootAtRef.current = Date.now();
            miss = 0;
            setState((prev) => ({ ...prev, gaveUp: false, attempts: 0, state: 'pending', error: null }));
            tick();
          };
          const onConfig = () => tick();

          tick();
          bus.addEventListener('config-changed', onConfig);
          bus.addEventListener('reconnect', reconnect);
          return () => {
            alive = false;
            if (timer) clearTimeout(timer);
            bus.removeEventListener('config-changed', onConfig);
            bus.removeEventListener('reconnect', reconnect);
          };
        }, [spaceId]);

        return state;
      }

      /**
       * v1.11.15 (P8.2 second slice): the host-published config schema, cached for five
       * minutes. The settings form uses it to refuse keys the host would reject.
       */
      let configSchemaCache = { at: 0, schema: null };
      function useConfigSchema() {
        const [schema, setSchema] = React.useState(configSchemaCache.schema);
        React.useEffect(() => {
          let alive = true;
          const fresh = configSchemaCache.schema && Date.now() - configSchemaCache.at < 5 * 60 * 1000;
          if (fresh) {
            setSchema(configSchemaCache.schema);
            return () => {
              alive = false;
            };
          }
          getJson(API.configSchema)
            .then(({ body }) => {
              if (!alive || !body || body.ok !== true || !Array.isArray(body.schema)) return;
              configSchemaCache = { at: Date.now(), schema: body.schema };
              setSchema(body.schema);
            })
            .catch(() => {
              /* the form still works: the server validates every write anyway */
            });
          return () => {
            alive = false;
          };
        }, []);
        return schema;
      }

      /**
       * Graph fetch keyed by the configured edge ceiling: when the setting
       * changes, the next render fetches with the new limit and redraws. A
       * `config-changed` event refetches immediately with the current limit.
       */
      function useGraph(limit, available, spaceId = DEFAULT_SPACE_ID) {
        const [state, setState] = React.useState({ graph: null, tagTree: null, error: null, limit: null });

        React.useEffect(() => {
          if (!available) return undefined;
          let alive = true;
          const load = () => {
            getJson(`${API.graph}?limit=${encodeURIComponent(limit)}&space=${encodeURIComponent(spaceId || DEFAULT_SPACE_ID)}`)
              .then(({ body }) => {
                if (!alive) return;
                if (body && body.ok && body.graph) {
                  setState({ graph: body.graph, tagTree: body.tagTree || null, error: null, limit });
                } else {
                  setState((prev) => ({ ...prev, error: (body && body.error) || { code: 'MEM_E_GRAPH', message: 'graph unavailable' }, limit }));
                }
              })
              .catch((error) => {
                if (alive) setState((prev) => ({ ...prev, error: { code: 'MEM_E_NETWORK', message: String(error) }, limit }));
              });
          };
          setState((prev) => ({ ...prev, error: null }));
          load();
          bus.addEventListener('config-changed', load);
          return () => {
            alive = false;
            bus.removeEventListener('config-changed', load);
          };
        }, [limit, available, spaceId]);

        return state;
      }

      /**
       * Recent-memory list for the panel's per-memory detail rows. This is the
       * HUMAN path: a person checks rows and uses 移动到… (the transfer dialog),
       * which talks straight to the transfer route and never asks the model; AI
       * self-initiated calls are blocked by the engine consent gate.
       */
      const TRUST_PROVENANCE_LABELS = {
        user_explicit: '用户原话', user_confirmed: '用户确认', tool_observation: '工具观察',
        tool_result: '工具结果', model_summary: '模型摘要', inference: '推断', asr: '语音识别',
        ocr: 'OCR', assistant_guess: '助手猜测', unverified: '未验证', unrecorded: '无出处',
      };
      function trustProvenanceLabel(provenance) {
        return TRUST_PROVENANCE_LABELS[provenance] || provenance || '无出处';
      }

      function useRecentMemories(available, spaceId = DEFAULT_SPACE_ID, supported = true, reloadKey = 0) {
        const [state, setState] = React.useState({ items: [], error: null, unsupported: false });

        React.useEffect(() => {
          if (!available) return undefined;
          if (!supported) {
            // Capability handshake: an old host does not serve /memories. Do not
            // fire a request that would 404 — report "unsupported" so the panel
            // shows a version hint instead of a raw error code.
            setState({ items: [], error: null, unsupported: true });
            return undefined;
          }
          let alive = true;
          const load = () => {
            getJson(`${API.memories}?limit=20&space=${encodeURIComponent(spaceId || DEFAULT_SPACE_ID)}`)
              .then(({ body }) => {
                if (!alive) return;
                if (body && body.ok && Array.isArray(body.events)) {
                  setState({ items: body.events, error: null, unsupported: false });
                } else {
                  setState({ items: [], error: (body && body.error) || { code: 'MEM_E_MEMORIES', message: 'memories unavailable' }, unsupported: false });
                }
              })
              .catch((error) => {
                if (alive) setState({ items: [], error: { code: 'MEM_E_NETWORK', message: String(error) }, unsupported: false });
              });
          };
          load();
          bus.addEventListener('config-changed', load);
          bus.addEventListener('space-changed', load);
          return () => {
            alive = false;
            bus.removeEventListener('config-changed', load);
            bus.removeEventListener('space-changed', load);
          };
        }, [available, spaceId, supported, reloadKey]);

        return state;
      }

      /**
       * Config comes from its own route, not from /stats: GET /config answers
       * before READY, so the settings form is populated during startup while a
       * POST is still refused with MEM_E_NOT_READY.
       */
      function useConfig({ pollMs = 15000 } = {}) {
        const [state, setState] = React.useState({ config: null, state: 'pending', error: null });

        React.useEffect(() => {
          let alive = true;
          const load = () => {
            getJson(API.config)
              .then(({ status, body }) => {
                if (!alive) return;
                if (body && body.config) {
                  setState({ config: body.config, state: body.state || 'pending', error: null });
                } else {
                  setState((prev) => ({
                    ...prev,
                    state: body && body.state ? body.state : prev.state,
                    error: (body && body.error) || { code: 'MEM_E_NETWORK', message: `HTTP ${status}` },
                  }));
                }
              })
              .catch((error) => {
                if (alive) setState((prev) => ({ ...prev, error: { code: 'MEM_E_NETWORK', message: String(error) } }));
              });
          };
          load();
          // A background migration swaps dataDir without a POST from this page;
          // poll so the form (address field, raw limits) converges on the truth.
          const timer = setInterval(load, pollMs);
          bus.addEventListener('config-changed', load);
          return () => {
            alive = false;
            clearInterval(timer);
            bus.removeEventListener('config-changed', load);
          };
        }, [pollMs]);

        return state;
      }

      // ---- presentation ------------------------------------------------------

      const palette = {
        card: 'var(--dsh-surface-raised, rgba(127,127,127,0.08))',
        border: 'var(--dsh-border-subtle, rgba(127,127,127,0.22))',
        muted: 'var(--dsh-text-muted, rgba(127,127,127,0.9))',
        text: 'var(--dsh-text-primary, currentColor)',
        accent: 'var(--dsh-accent, #4f8cff)',
        warn: 'var(--dsh-warning, #d99b2b)',
        danger: 'var(--dsh-danger, #d9534f)',
      };

      const cardStyle = {
        background: palette.card,
        border: `1px solid ${palette.border}`,
        borderRadius: 'var(--mem-r-lg)',
        padding: '10px 12px',
      };
      // v1.10.29 (UI 阶段 1): `labelStyle` 原来同时承担 field label / hint / 说明段落 /
      // 标题副行四种语义，51 处引用几乎都带 `bodyMutedStyle` 覆盖 ——
      // 覆盖本身就是“语义层缺失”的证据。拆成四个名字后，调用点不再靠覆写猜语义。
      const labelStyle = { fontSize: 'var(--mem-fs-sm)', color: palette.muted, marginBottom: 4 };
      const captionStyle = { fontSize: 'var(--mem-fs-caption)', color: palette.muted };
      const hintStyle = { fontSize: 'var(--mem-fs-caption)', color: palette.muted, lineHeight: 1.5 };
      const bodyMutedStyle = { fontSize: 'var(--mem-fs-sm)', color: palette.muted, marginBottom: 0 };
      const titleSubStyle = { fontSize: 'var(--mem-fs-sm)', color: palette.muted, marginBottom: 2 };

      const fmtNumber = (value) =>
        typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString('en-US') : '—';

      const fmtBytes = (bytes) => {
        if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return '—';
        if (bytes < 1024) return `${bytes} B`;
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
        return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
      };

      const fmtTime = (ms) => {
        if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '—';
        const date = new Date(ms);
        const pad = (n) => String(n).padStart(2, '0');
        return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
      };

      // ---- pure session / graph / space helpers ------------------------------
      //
      // These are exported from the module object so the bundle-contract tests can
      // exercise them without a DOM. They are also the ONLY place the panel does
      // arithmetic: the render path formats, it does not compute.

      /**
       * Header status bar text.
       *
       * The subtraction is `nativeTokenLimit * threshold - tokens`, not
       * `context.maxTokens`: `maxTokens` is the layered budget, while the count
       * the operator needs is the distance to the *native* handoff point. Keeping
       * this pure means an older host half that sends no `panel.session` still
       * renders a truthful zero instead of blanking the bar.
       */
      function statusBarText(sessionPanel) {
        const session = sessionPanel && typeof sessionPanel === 'object' ? sessionPanel : {};
        // A handoff already happened: the summary lives in L1.5, so there is no
        // "trigger point" left to count down to.
        if (session.handoffActive === true || session.rolloverActive === true) {
          return '[当前: 已交接 | 摘要已存为 L1.5]';
        }
        const tokens = Number(session.tokens);
        const limit = Number(session.nativeTokenLimit);
        const threshold = Number(session.threshold);
        const fallback = (Number.isFinite(limit) ? limit : 0) * (Number.isFinite(threshold) ? threshold : 0) - (Number.isFinite(tokens) ? tokens : 0);
        const explicit = session.remainingTokens;
        const remaining = explicit === undefined || explicit === null || !Number.isFinite(Number(explicit)) ? fallback : Number(explicit);
        const n = Math.max(0, Math.round(remaining) || 0);
        // Two literal forms (not a shared template): the exact strings are part of
        // the operator-facing contract the tests lock.
        if (session.mode === 'layered') return `[当前: 分层折叠 | 剩余 ${n} Tokens 触发交接]`;
        return `[当前: 原生模式 | 剩余 ${n} Tokens 触发交接]`;
      }

      /**
       * Graph filtered by a tag/path query, purely on the client.
       *
       * With no query this returns the SAME node/edge arrays (only the wrapper is
       * new), so the force layout's identity-based memo is not invalidated just
       * because the search box exists. Edges survive only when BOTH endpoints
       * survive: a dangling line would be a lie about connectivity.
       */
      function filterGraphByQuery(graph, query) {
        const safeGraph = graph && typeof graph === 'object' ? graph : null;
        const nodes = Array.isArray(safeGraph?.nodes) ? safeGraph.nodes : [];
        const edges = Array.isArray(safeGraph?.edges) ? safeGraph.edges : [];
        const needle = String(query ?? '').trim().toLowerCase();
        if (needle === '') {
          return safeGraph ? { ...safeGraph, nodes, edges, totalEdges: edges.length } : { nodes: [], edges: [], totalEdges: 0 };
        }
        if (!safeGraph) return { nodes: [], edges: [], totalEdges: 0 };
        const matches = (node) => {
          if (!node || typeof node !== 'object') return false;
          for (const field of [node.label, node.path, node.id]) {
            if (typeof field === 'string' && field.toLowerCase().includes(needle)) return true;
          }
          return false;
        };
        const keptNodes = nodes.filter(matches);
        const keptIds = new Set(keptNodes.map((node) => node.id));
        const keptEdges = edges.filter((edge) => edge && keptIds.has(edge.source) && keptIds.has(edge.target));
        return {
          ...safeGraph,
          nodes: keptNodes,
          edges: keptEdges,
          nodeCount: keptNodes.length,
          edgeCount: keptEdges.length,
          totalEdges: keptEdges.length,
        };
      }

      /**
       * The displayed-space decision after a successful transfer.
       *
       * Soft follow is opt-in (`context.autoSpaceFollow`): a failed transfer or a
       * missing target must leave the view exactly where the operator put it.
       */
      function nextSpaceAfterTransfer(meta) {
        const options = meta && typeof meta === 'object' ? meta : {};
        if (
          options.autoSpaceFollow === true &&
          options.ok === true &&
          typeof options.targetSpaceId === 'string' &&
          options.targetSpaceId.trim() !== ''
        ) {
          return options.targetSpaceId;
        }
        return options.currentSpace;
      }

      function StatCard(props) {
        return h(
          'div',
          // v1.10.30 (UI 阶段 2): the grid decides the column count now (auto-fit minmax),
          // so the card must not carry its own flex basis any more.
          { style: { ...cardStyle } },
          h('div', { style: labelStyle }, props.label),
          h('div', { style: { fontSize: 'var(--mem-fs-display)', fontWeight: 600, lineHeight: 1.2, fontVariantNumeric: 'tabular-nums' } }, props.value),
          props.hint ? h('div', { style: { ...bodyMutedStyle, marginTop: 4 } }, props.hint) : null,
        );
      }

      function Row(props) {
        return h(
          'div',
          {
            style: {
              display: 'flex',
              justifyContent: 'space-between',
              gap: 'var(--mem-5)',
              padding: '5px 0',
              borderBottom: `1px solid ${palette.border}`,
              fontSize: 'var(--mem-fs-body)',
            },
          },
          h('span', { style: { color: palette.muted } }, props.label),
          h('span', { style: { color: palette.text, fontVariantNumeric: 'tabular-nums' } }, props.value),
        );
      }

      function PhaseBadge(props) {
        const tones = { ready: palette.accent, failed: palette.danger, in_progress: palette.warn, pending: palette.muted };
        const text = { ready: '就绪', failed: '失败', in_progress: '启动中', pending: '等待启动' };
        const phase = props.phase;
        return h(
          'span',
          {
            style: {
              display: 'inline-flex',
              alignItems: 'center',
              gap: 'var(--mem-3)',
              fontSize: 'var(--mem-fs-sm)',
              color: tones[phase] || palette.muted,
              border: `1px solid ${tones[phase] || palette.border}`,
              borderRadius: 'var(--mem-r-pill)',
              padding: '2px 10px',
            },
          },
          h('span', { style: { width: 6, height: 6, borderRadius: 'var(--mem-r-pill)', background: tones[phase] || palette.muted } }),
          text[phase] || String(phase || '未知'),
        );
      }

      /** Failed banner: the phase, the error code and the one action that helps. */
      function FailureBanner(props) {
        const [busy, setBusy] = React.useState(false);
        const [result, setResult] = React.useState(null);
        const failure = props.error || {};

        const retry = async () => {
          setBusy(true);
          setResult(null);
          try {
            // Retry asks the engine to re-run bootstrap; the reconnect event
            // re-arms the poll even if the Host half itself is not mounted yet.
            const { status, body } = await getJson(API.retry, { method: 'POST' });
            setResult({ ok: status === 202 && body && body.ok !== false, text: (body && (body.message || body.code)) || `HTTP ${status}` });
          } catch (error) {
            setResult({ ok: false, text: String((error && error.message) || error) });
          } finally {
            setBusy(false);
            announce('reconnect');
          }
        };

        const reconnect = () => {
          announce('reconnect');
        };

        return h(
          'div',
          { style: { ...cardStyle, borderColor: palette.danger, display: 'flex', gap: 'var(--mem-5)', alignItems: 'center', justifyContent: 'space-between' } },
          h(
            'div',
            null,
            h('div', { style: { fontWeight: 600, marginBottom: 4, color: palette.danger } }, '记忆库启动失败'),
            h('div', { style: { fontSize: 'var(--mem-fs-body)' } }, `${failure.code || 'MEM_E_UNKNOWN'}: ${failure.message || '未知错误'}`),
            props.attempts ? h('div', { style: { ...bodyMutedStyle, marginTop: 4 } }, `已自动重试 ${props.attempts} 次`) : null,
            result ? h('div', { style: { ...bodyMutedStyle, marginTop: 4 } }, result.text) : null,
          ),
          h(
            'div',
            { style: { display: 'flex', gap: 'var(--mem-4)' } },
            h(
              'button',
              {
                type: 'button',
                onClick: reconnect,
                style: {
                  padding: '6px 14px',
                  borderRadius: 'var(--mem-r-md)',
                  border: `1px solid ${palette.border}`,
                  background: 'transparent',
                  color: palette.text,
                  cursor: 'pointer',
                  fontSize: 'var(--mem-fs-body)',
                  whiteSpace: 'nowrap',
                },
              },
              '重新连接',
            ),
            h(
              'button',
              {
                type: 'button',
                onClick: retry,
                disabled: busy,
                style: {
                  padding: '6px 14px',
                  borderRadius: 'var(--mem-r-md)',
                  border: `1px solid ${palette.danger}`,
                  background: 'transparent',
                  color: palette.danger,
                  cursor: busy ? 'default' : 'pointer',
                  fontSize: 'var(--mem-fs-body)',
                  whiteSpace: 'nowrap',
                },
              },
              busy ? '重试中…' : '重试',
              ),
            ),
          );
      }

      function PhaseCard(props) {
        const payload = props.payload;
        const shell = props.shellState || (payload && payload.state) || 'pending';
        if (shell === 'failed') {
          return h(FailureBanner, { error: payload?.error || props.error, attempts: props.attempts, gaveUp: props.gaveUp });
        }
        const spinning = shell === 'pending' || shell === 'in_progress' || props.loading;
        return h(
          'div',
          { style: cardStyle },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 'var(--mem-4)', fontSize: 'var(--mem-fs-body)' } },
            h('span', {
              style: {
                width: 12,
                height: 12,
                borderRadius: 'var(--mem-r-pill)',
                border: `2px solid ${palette.accent}`,
                borderTopColor: 'transparent',
                display: 'inline-block',
                animation: spinning ? undefined : 'none',
              },
            }),
            shell === 'in_progress' ? '正在迁移/加载索引…' : '正在启动…',
          ),
          h('div', { style: { ...labelStyle, marginTop: 8 } }, '启动在后台进行，检索就绪后本卡片会自动刷新。'),
          props.error
            ? h('div', { style: { ...bodyMutedStyle, marginTop: 4 } }, `${props.error.code || 'MEM_E_NETWORK'}: ${props.error.message || ''}`)
            : null,
        );
      }

      function MemoryIcon(props) {
        const size = (props && props.size) || 18;
        const active = Boolean(props && props.active);
        return h(
          'svg',
          {
            width: size,
            height: size,
            viewBox: '0 0 24 24',
            fill: 'none',
            // v1.9.18: `stroke` must be a STYLE, not an attribute: an SVG presentation
            // attribute does not resolve `var(--dsh-*)`, so `stroke="var(--…)"` is an
            // invalid colour and the glyph renders invisible (the blank tile).
            style: { stroke: active ? palette.accent : 'currentColor' },
            strokeWidth: 1.8,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            role: 'img',
            'aria-label': 'Hippocampus Memory',
          },
          h('path', { d: 'M12 3c-4.97 0-9 2.24-9 5s4.03 5 9 5 9-2.24 9-5-4.03-5-9-5Z' }),
          h('path', { d: 'M3 8v6c0 2.76 4.03 5 9 5s9-2.24 9-5V8' }),
          h('path', { d: 'M3 14v4c0 2.76 4.03 5 9 5s9-2.24 9-5v-4' }),
        );
      }

      // ---- sidebar entry: the PAIR, and the fallback ---------------------------
      //
      // CORRECTION (v1.9.16). v1.9.12 concluded that `sidebar.panellist` "does not
      // exist in this DSH" and moved the entry to `sidebar.footer.action`. The live
      // slot tree says otherwise: that seat is rendered and has eight active
      // occupants (dsh-market ×2, workspace-control ×4, dsh-context, rice-guard).
      //
      // What was actually missing is the CONTRACT: a `sidebar.panellist` id is a
      // panel ICON that addresses the `main` slot with the SAME id — the PAIR is the
      // feature, one half alone is "an icon that does nothing". dsh-market registers
      // exactly that pair (`main` key SIDEBAR_PANEL_ID + `panellist` id
      // SIDEBAR_PANEL_ID) inside `slots.inject`, and additionally holds fallback
      // seats, so a host without the seat degrades instead of going dark.
      //
      // This file therefore mounts the pair (icon + main panel) AND keeps the footer
      // entry as a fallback that hides itself the moment the icon actually renders.
      const MEMORY_PANEL_ID = 'hippocampus-panel';

      // v1.11.8 (P8.0): the runtime seat probe is GONE. The sidebar icon is the entry;
      // there is no footer fallback to hide, so nothing needs to prove the icon rendered.

      /**
       * v1.9.19: an error boundary around the panel.
       *
       * "The panel appears and vanishes in the same frame" is not a styling bug: the
       * owner unmounts the occupant as soon as our render throws, so the previous
       * build showed a flash of banner and then a blank main column with no message
       * anywhere. A boundary turns that into visible text.
       *
       * Built lazily because a test double may not implement React.Component.
       */
      const PanelErrorBoundary = (() => {
        if (!React || typeof React.Component !== 'function') return null;
        return class PanelErrorBoundary extends React.Component {
          constructor(props) {
            super(props);
            this.state = { error: null };
          }

          static getDerivedStateFromError(error) {
            return { error };
          }

          componentDidCatch(error) {
            report('memory panel render', error);
          }

          render() {
            if (this.state.error) {
              const error = this.state.error;
              return h(
                'div',
                { style: { padding: 16, fontFamily: 'ui-monospace, monospace', fontSize: 'var(--mem-fs-sm)', color: '#d9534f' } },
                h('div', { style: { fontWeight: 700, marginBottom: 6 } }, '海马体面板渲染失败'),
                h('div', null, `${(error && error.name) || 'Error'}: ${(error && error.message) || String(error)}`),
                h('pre', { style: { marginTop: 8, whiteSpace: 'pre-wrap', opacity: 0.75 } }, String((error && error.stack) || '').slice(0, 1200)),
              );
            }
            return this.props.children;
          }
        };
      })();

      /** The `settings.section` occupant: the form, behind a boundary so a throw shows text. */
      function MemorySettingsHost(props) {
        return PanelErrorBoundary ? h(PanelErrorBoundary, null, h(MemorySettings, props)) : h(MemorySettings, props);
      }

      function MemoryPanelHost() {
        // v1.11.13: the host column does not guarantee a height chain (100% resolved to
        // nothing, so `overflow:auto` had no box and the panel could not scroll at all).
        // Measure the viewport once per mount/resize and give the scroll box an explicit
        // pixel height — this works regardless of the slot wrapper's CSS.
        const ref = React.useRef(null);
        const useLayout = React.useLayoutEffect || React.useEffect;
        useLayout(() => {
          const node = ref.current;
          if (!node || typeof window === 'undefined') return undefined;
          const fit = () => {
            const top = node.getBoundingClientRect().top;
            const available = Math.max(240, window.innerHeight - top - 12);
            node.style.height = `${available}px`;
          };
          fit();
          window.addEventListener('resize', fit);
          return () => window.removeEventListener('resize', fit);
        }, []);
        return h(
          'div',
          {
            ref,
            'data-mem-scroll': 'panel',
            style: { minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain' },
          },
          PanelErrorBoundary ? h(PanelErrorBoundary, null, h(MemoryPanel)) : h(MemoryPanel),
        );
      }

      /**
       * The `sidebar.panellist` half.
       *
       * HOOK-FREE on purpose. This shell may invoke a slot renderer as a plain
       * function (dsh-market's own icon is hook-free too); a hook there throws
       * "Invalid hook call", the tile renders empty, and nothing downstream ever
       * learns the seat worked — which is precisely how 1.9.16 first shipped a
       * blank icon plus a footer button that refused to hide.
       */
      function MemoryPanelIcon(owner = {}) {
        return h(MemoryIcon, {
          size: owner && owner.size ? owner.size : 16,
          active: owner ? owner.active === true : false,
        });
      }


      // v1.11.11: no drawer, no footer launcher, no surface flag — the sidebar icon and
      // the `main` panel are the only entry and the only surface.

      // ---- v1.9.15 handoff → new conversation（v1.10.15 起不再有按钮） ----------
      //
      // v1.9.15 在侧边栏放了一个「续接」按钮：点击 = 开新会话并（可选）把交接摘要写进草稿。
      // v1.10.15 删除：交接现在由冷启动注入做到无感（新会话自动带 L1.5 摘要 + 前几轮原话），
      // 再放一个按钮只会制造第二条路径和第二个真相。`resumeWanted` 保留为纯函数（API/测试
      // 仍可判定“这条交接还值不值得继续”），但不再渲染任何 UI。
      /** A marker older than this is no longer "continue where you left off". */
      const RESUME_WINDOW_MS = 72 * 60 * 60 * 1000;

      function resumeWanted(view, now = Date.now()) {
        if (!view || view.resumeAvailable !== true) return false;
        if (view.active !== true && view.nextSessionRequired !== true) return false;
        const at = Number(view.at);
        return !Number.isFinite(at) || at <= 0 || now - at <= RESUME_WINDOW_MS;
      }

      // ---- v1.9.13 tag rail ---------------------------------------------------
      //
      // The rail lives INSIDE the memory panel because `sidebar.panellist` is an
      // ICON rail (one icon per panel id), not a list host: the shell renders the
      // icon there and the content in the `main` panel. The rail is a real browser —
      // counts come from the same /memories projection the panel uses, and clicking
      // a tag narrows the list. The preference persists per browser.
      const TAG_RAIL_KEY = 'hippocampus:tag-rail';
      function readTagRail() {
        try {
          return window.localStorage.getItem(TAG_RAIL_KEY) !== 'off';
        } catch (error) {
          return true;
        }
      }
      function writeTagRail(on) {
        try {
          window.localStorage.setItem(TAG_RAIL_KEY, on ? 'on' : 'off');
        } catch (error) {
          /* a private-mode browser keeps the choice for this page only */
        }
      }

      function TagRail(props) {
        const { enabled, spaceId = null, onPick = null, pick = null } = props || {};        const [tags, setTags] = React.useState([]);
        const [error, setError] = React.useState(null);
        React.useEffect(() => {
          if (!enabled) return undefined;
          let alive = true;
          const load = () => {
            getJson(`${API.memories}?limit=200${spaceId ? `&space=${encodeURIComponent(spaceId)}` : ''}`)
              .then(({ body }) => {
                if (!alive) return;
                const rows = (body && body.memories) || [];
                const counts = new Map();
                for (const row of rows) {
                  for (const tag of row.tags || []) counts.set(tag, (counts.get(tag) || 0) + 1);
                }
                setTags([...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40));
                setError(null);
              })
              .catch((caught) => {
                if (alive) setError(String((caught && caught.message) || caught));
              });
          };
          load();
          bus.addEventListener('config-changed', load);
          return () => {
            alive = false;
            bus.removeEventListener('config-changed', load);
          };
        }, [enabled, spaceId]);

        if (!enabled) return null;
        return h(
          'div',
          {
            style: {
              width: 208,
              flexShrink: 0,
              borderRight: `1px solid ${palette.border}`,
              padding: '10px 10px 16px',
              overflow: 'auto',
              display: 'flex',
              flexDirection: 'column',
              gap: 'var(--mem-2)',
            },
          },
          h('div', { style: { ...labelStyle, display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
            h('span', null, `标签（${tags.length}）`),
            pick ? h('button', { type: 'button', style: smallButtonStyle, onClick: () => onPick?.(null) }, '清除') : null,
          ),
          error ? h('div', { style: { fontSize: 'var(--mem-fs-caption)', color: palette.warn } }, error) : null,
          tags.length === 0 && !error
            ? h('div', { role: 'status', style: { fontSize: 'var(--mem-fs-caption)', color: palette.muted } }, '暂无标签')
            : null,
          tags.map(([tag, count]) => {
            const active = pick === tag;
            return h(
              'button',
              {
                key: tag,
                type: 'button',
                // v1.10.35 (UI 阶段 4): the chip is a toggle filter — announce the state.
                'aria-pressed': active,
                onClick: () => onPick?.(active ? null : tag),
                title: `按「${tag}」筛选（${count} 条）`,
                style: {
                  display: 'flex',
                  justifyContent: 'space-between',
                  gap: 'var(--mem-3)',
                  padding: '3px 6px',
                  background: active ? 'var(--dsh-surface-raised, rgba(127,127,127,0.16))' : 'transparent',
                  border: 'none',
                  borderRadius: 'var(--mem-r-sm)',
                  color: active ? palette.accent : palette.text,
                  cursor: 'pointer',
                  fontSize: 'var(--mem-fs-caption)',
                  textAlign: 'left',
                  overflow: 'hidden',
                },
              },
              h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, tag),
              h('span', { style: { color: palette.muted } }, String(count)),
            );
          }),
        );
      }

      function StorageRing(props) {
        const used = typeof props.used === 'number' && Number.isFinite(props.used) ? props.used : 0;
        const budget = props.budget || DEFAULT_BUDGET_MB * 1024 * 1024;
        const rawPercent = budget > 0 ? (used / budget) * 100 : 0;
        const over = rawPercent > 100;
        const percent = Math.max(0, Math.min(rawPercent, 100));
        const size = 132;
        const stroke = 12;
        const radius = (size - stroke) / 2;
        const circumference = 2 * Math.PI * radius;
        const dash = (percent / 100) * circumference;
        const tint = over ? palette.danger : palette.accent;

        return h(
          'div',
          { style: { ...cardStyle, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', minWidth: 180 } },
          h(
            'svg',
            { width: size, height: size, viewBox: `0 0 ${size} ${size}`, role: 'img', 'aria-label': `存储占用 ${rawPercent.toFixed(0)}%` },
            h('circle', { cx: size / 2, cy: size / 2, r: radius, fill: 'none', stroke: palette.border, strokeWidth: stroke }),
            h('circle', {
              cx: size / 2,
              cy: size / 2,
              r: radius,
              fill: 'none',
              stroke: tint,
              strokeWidth: stroke,
              strokeLinecap: 'round',
              strokeDasharray: `${dash} ${circumference - dash}`,
              transform: `rotate(-90 ${size / 2} ${size / 2})`,
            }),
            h(
              'text',
              { x: '50%', y: '47%', textAnchor: 'middle', fill: palette.text, style: { fontSize: 'var(--mem-fs-title)', fontWeight: 600, fontVariantNumeric: 'tabular-nums' } },
              fmtBytes(used),
            ),
            h(
              'text',
              { x: '50%', y: '62%', textAnchor: 'middle', fill: over ? palette.danger : palette.muted, style: { fontSize: 'var(--mem-fs-sm)', fontVariantNumeric: 'tabular-nums' } },
              `${rawPercent.toFixed(0)}%${over ? ' !' : ''}`,
            ),
          ),
          h('div', { style: { ...labelStyle, marginTop: 6, marginBottom: 0, color: over ? palette.danger : palette.muted } }, over ? `超出预算 ${fmtBytes(used - budget)}` : `预算 ${fmtBytes(budget)}`),
        );
      }

      // ---- force graph -------------------------------------------------------

      /** Deterministic PRNG so a redraw looks the same across reloads. */
      function mulberry32(seed) {
        let a = seed >>> 0;
        return () => {
          a = (a + 0x6d2b79f5) >>> 0;
          let t = Math.imul(a ^ (a >>> 15), 1 | a);
          t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
      }

      function hashSeed(text) {
        let hash = 2166136261;
        for (let i = 0; i < text.length; i += 1) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
        return hash >>> 0;
      }

      // ---- v1.7.4 graph geometry ---------------------------------------------
      // Pure math: no DOM, no React, deterministic. Exported as
      // `module.exports.graphGeometry` so the unit tests exercise real numbers
      // instead of asserting on source text.
      const GRAPH_MIN_RADIUS = 4;
      const GRAPH_MAX_RADIUS = 14;
      const GRAPH_LABEL_ROOM = 26;
      const GRAPH_PADDING = 16;
      // v1.7.5: dragging a node must NOT move the canvas. The old auto-pan made
      // the view follow the pointer, so the node looked like it flew away instead
      // of leaving the frame. Nodes may now be parked in a gutter around the world
      // (still recoverable with 适应视图 / 双击), and the canvas only moves when the
      // user drags empty space.
      const GRAPH_DRAG_GUTTER = 240;

      function clampNumber(value, low, high) {
        const numeric = Number(value);
        if (!Number.isFinite(numeric)) return low;
        return Math.max(low, Math.min(high, numeric));
      }

      /** Node radius in CSS pixels — stays constant however far the view zooms. */
      function computeRadius(node, maxWeight) {
        if (node && node.ghost === true) return 4;
        if (node && node.ghostRoot === true) return 6;
        const weight = Math.max(0, Number(node && node.weight) || 0);
        const ceiling = Math.max(1, Number(maxWeight) || 0);
        const scale = Math.min(1, Math.sqrt(weight / ceiling));
        return clampNumber(
          GRAPH_MIN_RADIUS + scale * (GRAPH_MAX_RADIUS - GRAPH_MIN_RADIUS),
          GRAPH_MIN_RADIUS,
          GRAPH_MAX_RADIUS,
        );
      }

      /**
       * The drawable world is at least the viewport and grows when `count` nodes
       * cannot be laid out readably inside it. Growing the world — then fitting
       * the view — is what replaced the old behaviour of cramming everything into
       * a fixed 640×320 box, which was the "dots piled up in the middle" bug.
       */
      function layoutWorld({ width, height, count } = {}) {
        const viewWidth = Math.max(160, Number(width) || 0);
        const viewHeight = Math.max(160, Number(height) || 0);
        const cell = 96; // diameter + label room + breathing space per node
        const needed = Math.max(1, Number(count) || 0) * cell * cell;
        const factor = clampNumber(Math.sqrt(needed / (viewWidth * viewHeight)), 1, 3);
        return {
          x: 0,
          y: 0,
          width: Math.round(viewWidth * factor),
          height: Math.round(viewHeight * factor),
          factor,
        };
      }

      function graphBounds(positions) {
        if (!positions || positions.length === 0) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const position of positions) {
          const r = Number(position.r) || 6;
          minX = Math.min(minX, position.x - r);
          minY = Math.min(minY, position.y - r);
          maxX = Math.max(maxX, position.x + r);
          maxY = Math.max(maxY, position.y + r);
        }
        return { minX, minY, maxX, maxY };
      }

      /**
       * Viewport transform that shows the whole graph. `k` may exceed 1 a little
       * so a 3-node graph is not lost in a corner, but never so far that a node
       * leaves the frame.
       */
      function fitView(positions, viewport, { padding = 40, maxScale = 1.4 } = {}) {
        const viewWidth = Math.max(80, Number(viewport && viewport.width) || 0);
        const viewHeight = Math.max(80, Number(viewport && viewport.height) || 0);
        if (!positions || positions.length === 0) return { x: 0, y: 0, k: 1 };
        const bounds = graphBounds(positions);
        const width = Math.max(1, bounds.maxX - bounds.minX + padding * 2);
        const height = Math.max(1, bounds.maxY - bounds.minY + padding * 2);
        const k = clampNumber(Math.min(maxScale, viewWidth / width, viewHeight / height), 0.2, 1.4);
        return {
          x: (viewWidth - width * k) / 2 - (bounds.minX - padding) * k,
          y: (viewHeight - height * k) / 2 - (bounds.minY - padding) * k,
          k,
        };
      }

      /**
       * Position the graph ONCE, off the render path.
       *
       * Force model equivalent to d3-force's trio (link spring, charge repulsion,
       * centring) with a fixed iteration budget and a deterministic seed. The
       * result is frozen in a ref by the caller, so progressive reveal — which
       * only changes how many frozen coordinates are painted — can never restart
       * the simulation.
       *
       * v1.7.4: distances and forces scale with the world size (not with a fixed
       * 640px constant), the centring force is a gentle spring instead of the old
       * `(width/2 - x) / width * 2` term that dwarfed repulsion and collapsed the
       * cloud, and every coordinate is clamped to the world, not to a 640×320 box.
       */
      function computeLayout(nodes, edges, width, height, maxWeight) {
        const worldWidth = Math.max(80, Number(width) || 0);
        const worldHeight = Math.max(80, Number(height) || 0);
        const rand = mulberry32(hashSeed(nodes.map((node) => node.id).join('|')));
        const index = new Map(nodes.map((node, i) => [node.id, i]));
        const count = nodes.length;
        const positions = nodes.map((node, i) => ({
          id: node.id,
          x: worldWidth / 2 + (rand() - 0.5) * worldWidth * 0.5 + (i % 7) * 2,
          y: worldHeight / 2 + (rand() - 0.5) * worldHeight * 0.5 + (i % 5) * 2,
          vx: 0,
          vy: 0,
          r: computeRadius(node, maxWeight),
          // Isolated nodes get extra jitter so they cannot sit in a neat pile.
          jitter: (rand() - 0.5) * 24,
        }));

        const links = edges
          .map((edge) => ({ a: index.get(edge.source), b: index.get(edge.target), weight: edge.weight || 1 }))
          .filter((link) => link.a !== undefined && link.b !== undefined);

        const area = worldWidth * worldHeight;
        const spacing = clampNumber(Math.sqrt((area * 0.08) / Math.max(1, count)), 44, 150);
        const repulsion = 0.9 * spacing * spacing;
        const iterations = Math.min(600, 80 + count * 8);
        for (let step = 0; step < iterations; step += 1) {
          const alpha = 0.9 * (1 - step / iterations) + 0.02;
          for (let i = 0; i < count; i += 1) {
            for (let j = i + 1; j < count; j += 1) {
              const a = positions[i];
              const b = positions[j];
              let dx = a.x - b.x;
              let dy = a.y - b.y;
              let distance = Math.sqrt(dx * dx + dy * dy);
              if (distance < 0.001) {
                dx = (rand() - 0.5) * 2;
                dy = (rand() - 0.5) * 2;
                distance = 1;
              }
              const d = Math.max(6, distance); // clamp so a near-collision cannot explode
              const force = (repulsion / (d * d)) * alpha;
              const fx = (dx / distance) * force;
              const fy = (dy / distance) * force;
              a.vx += fx;
              a.vy += fy;
              b.vx -= fx;
              b.vy -= fy;
            }
          }
          for (const link of links) {
            const a = positions[link.a];
            const b = positions[link.b];
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const distance = Math.sqrt(dx * dx + dy * dy) || 1;
            const target = 46 + 0.9 * ((a.r || 6) + (b.r || 6));
            const force = ((distance - target) / distance) * 0.04 * alpha * Math.min(2, link.weight);
            a.vx += dx * force;
            a.vy += dy * force;
            b.vx -= dx * force;
            b.vy -= dy * force;
          }
          let fastest = 0;
          for (let i = 0; i < count; i += 1) {
            const node = positions[i];
            // Gentle spring: 1/50 of the remaining distance per unit alpha.
            node.vx += (worldWidth / 2 - node.x) * 0.02 * alpha;
            node.vy += (worldHeight / 2 - node.y) * 0.02 * alpha;
            node.vx *= 0.72;
            node.vy *= 0.72;
            node.x = clampNumber(node.x + node.vx + node.jitter * 0.05, GRAPH_PADDING, worldWidth - GRAPH_PADDING);
            node.y = clampNumber(node.y + node.vy + node.jitter * 0.05, GRAPH_PADDING, worldHeight - GRAPH_PADDING);
            fastest = Math.max(fastest, Math.abs(node.vx), Math.abs(node.vy));
          }
          if (step > 40 && fastest < 0.05) break;
        }
        return positions;
      }

      /**
       * Post-pass that guarantees readable spacing: every pair is pushed apart
       * until the gap covers both radii plus label room, and each push stays
       * inside the world so no node slides out of reach.
       */
      function separateOverlaps(positions, { width = null, height = null, padding = GRAPH_PADDING, passes = 16 } = {}) {
        const worldWidth = Number.isFinite(Number(width)) ? Number(width) : null;
        const worldHeight = Number.isFinite(Number(height)) ? Number(height) : null;
        const clampX = (value) => (worldWidth === null ? value : clampNumber(value, padding, worldWidth - padding));
        const clampY = (value) => (worldHeight === null ? value : clampNumber(value, padding, worldHeight - padding));
        for (let pass = 0; pass < passes; pass += 1) {
          let moved = false;
          for (let i = 0; i < positions.length; i += 1) {
            for (let j = i + 1; j < positions.length; j += 1) {
              const a = positions[i];
              const b = positions[j];
              const minDistance = (a.r || 6) + (b.r || 6) + GRAPH_LABEL_ROOM;
              const dx = a.x - b.x;
              const dy = a.y - b.y;
              const distance = Math.sqrt(dx * dx + dy * dy);
              if (distance >= minDistance) continue;
              const push = (minDistance - distance) / 2 + 0.5;
              const angle = distance > 0.001 ? Math.atan2(dy, dx) : ((i * 37 + j * 17) % 628) / 100;
              const ux = Math.cos(angle);
              const uy = Math.sin(angle);
              a.x = clampX(a.x + ux * push);
              a.y = clampY(a.y + uy * push);
              b.x = clampX(b.x - ux * push);
              b.y = clampY(b.y - uy * push);
              moved = true;
            }
          }
          if (!moved) break;
        }
        return positions;
      }

      /**
       * Force graph with drag.
       *
       * The layout is computed once and frozen into `layoutRef`; dragging then
       * mutates those frozen coordinates and paints the DOM directly through
       * refs. No `setState` runs during a drag: React re-renders (the 3s stats
       * poll) reuse the same mutated coordinates, so the picture cannot jump.
       * On release the node is unpinned and a short local alpha relaxation runs
       * over its 1-hop neighbourhood — again writing straight to the DOM.
       */
      /** Header pill button: the active/history switch. */
      const toggleStyle = (active) => ({
        padding: '2px 9px',
        borderRadius: 'var(--mem-r-pill)',
        border: `1px solid ${active ? palette.accent : palette.border}`,
        background: active ? 'rgba(79,140,255,0.14)' : 'transparent',
        color: active ? palette.accent : palette.muted,
        fontSize: 'var(--mem-fs-caption)',
        cursor: 'pointer',
      });

      /**
       * Pure ghost-graph projection for the history view.
       *
       * `ghosts` is the tag tree's grace list (`{id, name, parentId, graceUntil}`).
       * Each ghost becomes a translucent node under a synthetic root anchor, so the
       * picture answers "this branch is fading" without touching the live graph.
       * Exported for the bundle-contract tests: the component itself cannot render
       * in Node, and this is the only geometry decision worth locking.
       */
      function ghostGraphParts(ghosts) {
        const rootNodes = new Map();
        const nodes = [];
        const edges = [];
        for (const ghost of Array.isArray(ghosts) ? ghosts : []) {
          if (!ghost || typeof ghost.name !== 'string') continue;
          const rootName = typeof ghost.parentId === 'string' ? ghost.parentId.replace(/^root:/, '') : 'history';
          const rootId = 'ghostroot:' + rootName;
          if (!rootNodes.has(rootId)) rootNodes.set(rootId, { id: rootId, label: rootName, ghostRoot: true, weight: 0.4, events: 0 });
          const ghostId = 'ghost:' + (typeof ghost.id === 'string' ? ghost.id : ghost.name);
          nodes.push({
            id: ghostId,
            label: ghost.name,
            ghost: true,
            weight: 0.2,
            events: 0,
            graceUntil: Number.isFinite(ghost.graceUntil) ? ghost.graceUntil : null,
            path: typeof ghost.parentId === 'string' ? rootName + '/' + ghost.name : ghost.name,
          });
          edges.push({ source: rootId, target: ghostId, weight: 0.5, ghost: true });
        }
        return { rootNodes: [...rootNodes.values()], nodes, edges };
      }

      /**
       * Tag search box above the graph.
       *
       * WHY no timer: the Host's native `Enter` keydown is the trigger. A delay
       * (or a `setTimeout` edge) would race the host — the query could paint after
       * a later keystroke already changed it, or the graph could re-layout while
       * the operator is still typing. One keydown, one committed query, no timer.
       * The input stays controlled locally so typing never touches the graph.
       */
      function TagSearch(props) {
        return h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 'var(--mem-4)', flexWrap: 'wrap' } },
          h(
            'div',
            { style: bodyMutedStyle },
            '标签检索',
          ),
          h('input', {
            type: 'text',
            value: props.value,
            placeholder: '输入标签或路径后按回车（Enter）',
            onChange: (event) => props.onChange(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter') {
                // Native Enter is the ONLY trigger: no cached delay, no backoff.
                event.preventDefault?.();
                props.onSubmit(event.currentTarget?.value ?? props.value);
              }
            },
            style: {
              flex: '1 1 240px',
              maxWidth: 360,
              padding: '6px 10px',
              borderRadius: 'var(--mem-r-md)',
              border: `1px solid ${palette.border}`,
              background: 'transparent',
              color: palette.text,
              fontSize: 'var(--mem-fs-body)',
            },
          }),
          props.value
            ? h(
                'button',
                {
                  type: 'button',
                  onClick: () => props.onChange(''),
                  style: { ...toggleStyle(false), fontSize: 'var(--mem-fs-sm)' },
                },
                '清空',
              )
            : null,
        );
      }

      // ---- v1.7.4 activity glow ---------------------------------------------

      // v1.10.34 (UI 阶段 3): glow 颜色不再写死深色 hex，而是引用主题 token。
      // 现场体检（session-8d8bc7a6 的方案）：`#0a1b3d`/`#ffe3b0`/`#ffb481`/`#5a2b00`
      // 这几组写死在 JS 里，浅色主题下会和暖橙撞成脏色，而且没法随主题调。
      // 现在 strong 直接用主题语义色，weak/capture 用 color-mix 与透明混合；
      // 「自定义 glow 色」那条路仍走 hex（用户显式给的颜色），保持原样。
      const GLOW_PRESETS = {
        accent: {
          strong: 'var(--mem-accent)',
          weak: 'color-mix(in oklab, var(--mem-accent) 45%, transparent)',
          capture: 'color-mix(in oklab, var(--mem-accent) 28%, transparent)',
        },
        vivid: {
          strong: 'var(--mem-ok)',
          weak: 'color-mix(in oklab, var(--mem-ok) 45%, transparent)',
          capture: 'color-mix(in oklab, var(--mem-ok) 28%, transparent)',
        },
        warm: {
          strong: 'var(--mem-warn)',
          weak: 'color-mix(in oklab, var(--mem-warn) 45%, transparent)',
          capture: 'color-mix(in oklab, var(--mem-warn) 28%, transparent)',
        },
      };
      const GLOW_STRONG_TAG_LIMIT = 6;
      const GLOW_WEAK_TAG_LIMIT = 24;
      const GLOW_DWELL_MS = 2400;
      const GLOW_FRESH_MS = 6000;

      function normalizeHex(value) {
        return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value.trim()) ? value.trim().toLowerCase() : null;
      }

      function mixHex(a, b, ratio) {
        const left = normalizeHex(a) || '#4f8cff';
        const right = normalizeHex(b) || '#ffffff';
        const blend = (offset) => {
          const x = parseInt(left.slice(offset, offset + 2), 16);
          const y = parseInt(right.slice(offset, offset + 2), 16);
          return Math.round(x + (y - x) * ratio).toString(16).padStart(2, '0');
        };
        return '#' + blend(1) + blend(3) + blend(5);
      }

      /**
       * Glow colours, derived from the theme accent by default so a white canvas
       * keeps enough contrast (the shadow is dark blue, not a pale wash).
       */
      function glowColors({ preset = 'accent', custom = null } = {}) {
        if (normalizeHex(custom)) {
          const base = normalizeHex(custom);
          return { strong: mixHex(base, '#0a1b3d', 0.35), weak: mixHex(base, '#ffffff', 0.55), capture: mixHex(base, '#ffffff', 0.2) };
        }
        return GLOW_PRESETS[preset] || GLOW_PRESETS.accent;
      }

      const GRAPH_STYLE = [
        '.hp-graph svg g.hp-glow-strong circle.hp-dot { stroke: var(--hip-glow-strong); stroke-width: 2.4; filter: drop-shadow(0 0 3px var(--hip-glow-strong)) drop-shadow(0 0 11px var(--hip-glow-strong)); }',
        '.hp-graph svg g.hp-glow-weak circle.hp-dot { stroke: var(--hip-glow-weak); stroke-width: 1.8; filter: drop-shadow(0 0 5px var(--hip-glow-weak)); }',
        '.hp-graph svg g.hp-glow-capture circle.hp-dot { stroke: var(--hip-glow-capture); stroke-width: 2; animation: hp-glow-pulse 620ms ease-out 1; }',
        '@keyframes hp-glow-pulse { 0% { filter: drop-shadow(0 0 0 var(--hip-glow-capture)); } 45% { filter: drop-shadow(0 0 12px var(--hip-glow-capture)); } 100% { filter: drop-shadow(0 0 2px var(--hip-glow-capture)); } }',
        '@media (prefers-reduced-motion: reduce) { .hp-graph svg g.hp-glow-capture circle.hp-dot { animation: none; } }',
      ].join('\n');

      /** Poll the activity feed; it is decoration, so every failure is silent. */
      function useActivity({ spaceId, enabled, intervalMs = 1000 }) {
        const [feed, setFeed] = React.useState({ items: [], cursor: 0, at: 0 });
        // v1.11.8 (P8.1): the cursor lives in a ref. As an effect dependency it restarted
        // the 1s timer after every batch, which roughly doubled the request rate.
        const cursorRef = React.useRef(0);
        React.useEffect(() => {
          if (!enabled) return undefined;
          let alive = true;
          let timer = 0;
          const tick = async () => {
            if (!alive) return;
            try {
              if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
              const query = new URLSearchParams();
              if (spaceId) query.set('space', spaceId);
              query.set('since', String(cursorRef.current || 0));
              const response = await fetch(API.activity + '?' + query.toString(), { headers: { accept: 'application/json' } });
              if (!response.ok) return;
              const payload = await response.json();
              if (!alive) return;
              const items = Array.isArray(payload.items) ? payload.items : [];
              if (items.length > 0) {
                const next = Number(payload.cursor) || cursorRef.current;
                cursorRef.current = next;
                setFeed({ items, cursor: next, at: Date.now() });
              }
            } catch {
              /* activity is a hint, never a dependency */
            }
          };
          tick();
          timer = setInterval(tick, intervalMs);
          return () => {
            alive = false;
            clearInterval(timer);
          };
        }, [spaceId, enabled, intervalMs]);
        return feed;
      }

      function KnowledgeGraph(props) {
        const graph = props.graph;
        const ui = (props.config && props.config.ui) || {};
        const glowEnabled = ui.graphGlowEnabled !== false;
        const glowLook = { preset: ui.graphGlowPreset || 'accent', custom: ui.graphGlowCustom || null };
        const canvasTint = ui.graphCanvasTint || 'auto';
        const colors = glowColors(glowLook);
        const canvasBackground = canvasTint === 'none' ? 'transparent' : canvasTint === 'tint' ? 'rgba(79,140,255,0.055)' : 'rgba(15,23,42,0.035)';
        const spaceId = props.spaceId || null;
        const wrapRef = React.useRef(null);
        const [boxWidth, setBoxWidth] = React.useState(640);
        // Real pixels, not a fixed 640×320 drawing: a narrow side rail must not
        // scale dots and labels down to nothing.
        const width = Math.max(240, Math.round(boxWidth));
        const height = Math.max(280, Math.min(520, Math.round(width * 0.55)));
        const nodes = (graph && graph.nodes) || [];
        const edges = (graph && graph.edges) || [];
        // Ghost nodes come from the tag tree's grace window (state/tag-tree.json via
        // the graph route). They are laid out WITH the live graph but painted with
        // opacity 0 until "历史全貌" is on — a fade, never a re-layout jump.
        const ghosts = Array.isArray(props.ghosts) ? props.ghosts : [];
        const [history, setHistory] = React.useState(false);
        const ghostParts = ghostGraphParts(ghosts);
        const ghostRootNodes = ghostParts.rootNodes;
        const ghostNodes = ghostParts.nodes;
        const ghostEdges = ghostParts.edges;
        const allNodes = [...nodes, ...ghostRootNodes, ...ghostNodes];
        const allEdges = [...edges, ...ghostEdges];

        const maxWeight = Math.max(1, ...allNodes.map((node) => node.weight || 0));
        const layoutRef = React.useRef(null);
        const layoutKey =
          allNodes.length +
          ':' +
          allEdges.length +
          ':' +
          (graph ? graph.generatedAt : 0) +
          ':' +
          ghostNodes.map((node) => node.id).join(',') +
          ':' +
          Math.round(width / 16) +
          'x' +
          Math.round(height / 16);
        if (!layoutRef.current || layoutRef.current.key !== layoutKey) {
          const world = layoutWorld({ width, height, count: allNodes.length });
          const positions = separateOverlaps(computeLayout(allNodes, allEdges, world.width, world.height, maxWeight), {
            width: world.width,
            height: world.height,
          });
          layoutRef.current = { key: layoutKey, positions, world };
        }
        const positions = layoutRef.current.positions;
        const world = layoutRef.current.world;
        const byId = new Map(positions.map((position) => [position.id, position]));
        const indexOfId = new Map(positions.map((position, i) => [position.id, i]));

        // ---- DOM handles: dragging must not go through React -----------------
        const svgRef = React.useRef(null);
        const nodeEls = React.useRef([]);
        const lineEls = React.useRef([]);
        const dragRef = React.useRef(null);
        const rafRef = React.useRef(0);
        const aliveRef = React.useRef(true);
        // v1.5.6: viewport transform (Ctrl+drag pan / Ctrl+wheel zoom). Kept in a ref
        // and applied to a <g> imperatively, so panning never re-renders the graph.
        const groupRef = React.useRef(null);
        const viewRef = React.useRef({ x: 0, y: 0, k: 1 });
        const panRef = React.useRef(null);
        const applyView = () => {
          const g = groupRef.current;
          if (!g) return;
          const v = viewRef.current;
          g.setAttribute('transform', `translate(${v.x}, ${v.y}) scale(${v.k})`);
        };
        const fitToContent = () => {
          viewRef.current = fitView(positions, { width, height });
          applyView();
        };
        const resetView = fitToContent;

        // Measure the card so the drawing matches the space it actually has.
        React.useEffect(() => {
          const el = wrapRef.current;
          if (!el) return undefined;
          const measure = () => {
            const rect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
            const next = Math.max(240, Math.round((rect && rect.width) || 640));
            setBoxWidth((prev) => (Math.abs(prev - next) > 24 ? next : prev));
          };
          measure();
          if (typeof ResizeObserver === 'function') {
            const observer = new ResizeObserver(measure);
            observer.observe(el);
            return () => observer.disconnect();
          }
          if (typeof window !== 'undefined' && window.addEventListener) {
            window.addEventListener('resize', measure);
            return () => window.removeEventListener('resize', measure);
          }
          return undefined;
        }, []);

        // A fresh layout (or a resize) is shown in full.
        React.useEffect(() => {
          viewRef.current = fitView(positions, { width, height });
          applyView();
        }, [layoutKey, width, height]);

        React.useEffect(() => {
          aliveRef.current = true;
          // Fallback for engines where pointer capture on an SVG child fails:
          // releasing outside the SVG must still end the drag (and must never
          // leave a node pinned forever).
          const onWindowUp = (evt) => {
            if (panRef.current) panRef.current = null;
            const drag = dragRef.current;
            if (!drag || drag.pointerId !== evt.pointerId) return;
            dragRef.current = null;
            const position = positions[drag.index];
            if (position) position.pinned = false;
            if (drag.moved) relaxAround(drag.id);
          };
          if (typeof window !== 'undefined' && window.addEventListener) {
            window.addEventListener('pointerup', onWindowUp);
            window.addEventListener('pointercancel', onWindowUp);
          }
          return () => {
            aliveRef.current = false;
            if (rafRef.current) cancelAnimationFrame(rafRef.current);
            if (typeof window !== 'undefined' && window.removeEventListener) {
              window.removeEventListener('pointerup', onWindowUp);
              window.removeEventListener('pointercancel', onWindowUp);
            }
          };
        }, []);

        // v1.5.6: native wheel listener (passive:false) so Ctrl+wheel can zoom the
        // graph without the page scrolling. Plain wheel keeps the page behaviour.
        React.useEffect(() => {
          const svg = svgRef.current;
          if (!svg || typeof svg.addEventListener !== 'function') return undefined;
          const onWheel = (evt) => {
            if (!(evt.ctrlKey || evt.metaKey)) return;
            evt.preventDefault();
            zoomAt(evt);
          };
          svg.addEventListener('wheel', onWheel, { passive: false });
          return () => svg.removeEventListener('wheel', onWheel);
        }, []);

        // Progressive reveal paints frozen coordinates only; it never re-runs
        // the layout above, so the graph cannot jump back to the start.
        const [revealed, setRevealed] = React.useState(0);
        React.useEffect(() => {
          setRevealed(0);
          if (allNodes.length === 0) return undefined;
          let current = 0;
          const timer = setInterval(() => {
            current = Math.min(allNodes.length, current + Math.max(1, Math.ceil(allNodes.length / 24)));
            setRevealed(current);
            if (current >= allNodes.length) clearInterval(timer);
          }, 70);
          return () => clearInterval(timer);
        }, [layoutKey, allNodes.length]);

        const [focus, setFocus] = React.useState(null);
        const feed = useActivity({ spaceId, enabled: glowEnabled });
        const glowTimer = React.useRef(0);
        React.useEffect(() => {
          if (!glowEnabled) return undefined;
          const clearGlow = () => {
            for (const el of nodeEls.current) {
              if (el && el.classList) el.classList.remove('hp-glow-strong', 'hp-glow-weak', 'hp-glow-capture');
            }
          };
          const now = Date.now();
          const fresh = (feed.items || []).filter((item) => now - (Number(item.at) || now) <= GLOW_FRESH_MS);
          clearGlow();
          if (fresh.length === 0) return undefined;
          const strong = new Set();
          const capture = new Set();
          const weak = new Set();
          for (const item of fresh) {
            const tags = Array.isArray(item.tags) ? item.tags : [];
            for (const tag of tags) {
              if (typeof tag !== 'string') continue;
              if (item.kind === 'capture') capture.add(tag);
              else strong.add(tag);
            }
          }
          for (const edge of allEdges) {
            if (strong.has(edge.source)) weak.add(edge.target);
            else if (strong.has(edge.target)) weak.add(edge.source);
          }
          for (const tag of strong) weak.delete(tag);
          for (const tag of capture) weak.delete(tag);
          for (const position of positions) {
            const el = nodeEls.current[indexOfId.get(position.id)];
            if (!el || !el.classList) continue;
            if (capture.has(position.id)) el.classList.add('hp-glow-capture');
            else if (strong.has(position.id) && strong.size <= GLOW_STRONG_TAG_LIMIT) el.classList.add('hp-glow-strong');
            else if (weak.has(position.id) && weak.size <= GLOW_WEAK_TAG_LIMIT) el.classList.add('hp-glow-weak');
          }
          glowTimer.current = setTimeout(clearGlow, GLOW_DWELL_MS);
          return () => {
            if (glowTimer.current) clearTimeout(glowTimer.current);
            clearGlow();
          };
        }, [feed.at, glowEnabled, layoutKey]);

        /** Repaint node transforms + every rendered line from the frozen array. */
        const paint = () => {
          for (let i = 0; i < positions.length; i += 1) {
            const el = nodeEls.current[i];
            if (el) el.setAttribute('transform', `translate(${positions[i].x}, ${positions[i].y})`);
          }
          for (let i = 0; i < allEdges.length; i += 1) {
            const el = lineEls.current[i];
            if (!el) continue;
            const a = byId.get(allEdges[i].source);
            const b = byId.get(allEdges[i].target);
            if (!a || !b) continue;
            el.setAttribute('x1', a.x);
            el.setAttribute('y1', a.y);
            el.setAttribute('x2', b.x);
            el.setAttribute('y2', b.y);
          }
        };

        /** Client point -> viewBox point (before pan/zoom), so a drag tracks the cursor exactly. */
        const toView = (evt) => {
          const svg = svgRef.current;
          if (!svg) return { x: 0, y: 0 };
          const rect = svg.getBoundingClientRect();
          const scaleX = rect.width ? width / rect.width : 1;
          const scaleY = rect.height ? height / rect.height : 1;
          return { x: (evt.clientX - rect.left) * scaleX, y: (evt.clientY - rect.top) * scaleY };
        };

        /** Client point -> graph coordinates (viewBox point through the pan/zoom transform). */
        const toSvg = (evt) => {
          const raw = toView(evt);
          const view = viewRef.current;
          return { x: (raw.x - view.x) / view.k, y: (raw.y - view.y) / view.k };
        };

        // ---- v1.5.6 Ctrl interactions: pan by drag, zoom by wheel -----------------
        const startPan = (evt) => {
          if (evt.button !== undefined && evt.button !== 0) return;
          const view = viewRef.current;
          panRef.current = {
            pointerId: evt.pointerId,
            startX: evt.clientX,
            startY: evt.clientY,
            originX: view.x,
            originY: view.y,
          };
          try {
            svgRef.current?.setPointerCapture(evt.pointerId);
          } catch {
            /* pointer capture is best-effort */
          }
          evt.preventDefault?.();
        };

        const panMove = (evt) => {
          const pan = panRef.current;
          if (!pan || pan.pointerId !== evt.pointerId) return false;
          const svg = svgRef.current;
          if (!svg) return true;
          const rect = svg.getBoundingClientRect();
          const scaleX = rect.width ? width / rect.width : 1;
          const scaleY = rect.height ? height / rect.height : 1;
          viewRef.current = {
            ...viewRef.current,
            x: pan.originX + (evt.clientX - pan.startX) * scaleX,
            y: pan.originY + (evt.clientY - pan.startY) * scaleY,
          };
          applyView();
          return true;
        };

        const endPan = (evt) => {
          if (!panRef.current || panRef.current.pointerId !== evt.pointerId) return false;
          panRef.current = null;
          try {
            svgRef.current?.releasePointerCapture(evt.pointerId);
          } catch {
            /* already released */
          }
          return true;
        };

        /** Zoom around the cursor so the tag under the pointer stays put. */
        const zoomAt = (evt) => {
          const svg = svgRef.current;
          if (!svg) return;
          const view = viewRef.current;
          const raw = toView(evt);
          const gx = (raw.x - view.x) / view.k;
          const gy = (raw.y - view.y) / view.k;
          const factor = Math.exp(-Number(evt.deltaY || 0) * 0.0015);
          const k = Math.max(0.4, Math.min(3, view.k * factor));
          viewRef.current = { x: raw.x - gx * k, y: raw.y - gy * k, k };
          applyView();
        };

        /** Local relaxation: the dragged node and its neighbours only, alpha-decayed. */
        const relaxAround = (centerId) => {
          const centerIndex = indexOfId.get(centerId);
          if (centerIndex === undefined) return;
          const local = new Set([centerIndex]);
          for (const edge of allEdges) {
            if (edge.source === centerId) local.add(indexOfId.get(edge.target));
            else if (edge.target === centerId) local.add(indexOfId.get(edge.source));
          }
          const localIndexes = [...local].filter((index) => Number.isInteger(index));
          const localSet = new Set(localIndexes);
          const links = allEdges
            .map((edge) => ({ a: indexOfId.get(edge.source), b: indexOfId.get(edge.target), weight: edge.weight || 1 }))
            .filter((link) => link.a !== undefined && link.b !== undefined && (localSet.has(link.a) || localSet.has(link.b)));

          let alpha = 0.5;
          let frame = 0;
          const step = () => {
            if (!aliveRef.current) return;
            alpha *= 0.93;
            frame += 1;
            for (const i of localIndexes) {
              const node = positions[i];
              for (const j of localIndexes) {
                if (i === j) continue;
                const other = positions[j];
                const dx = node.x - other.x;
                const dy = node.y - other.y;
                const distance = Math.max(1, Math.sqrt(dx * dx + dy * dy));
                const force = (220 / (distance * distance)) * alpha;
                node.vx += (dx / distance) * force;
                node.vy += (dy / distance) * force;
              }
            }
            for (const link of links) {
              const a = positions[link.a];
              const b = positions[link.b];
              const dx = b.x - a.x;
              const dy = b.y - a.y;
              const distance = Math.max(1, Math.sqrt(dx * dx + dy * dy));
              const target = 46 + 0.9 * ((a.r || 6) + (b.r || 6));
              const force = ((distance - target) / distance) * 0.06 * alpha * Math.min(2, link.weight);
              a.vx += dx * force;
              a.vy += dy * force;
              b.vx -= dx * force;
              b.vy -= dy * force;
            }
            for (const i of localIndexes) {
              const node = positions[i];
              node.vx *= 0.7;
              node.vy *= 0.7;
              node.x = clampNumber(node.x + node.vx, GRAPH_PADDING - GRAPH_DRAG_GUTTER, world.width - GRAPH_PADDING + GRAPH_DRAG_GUTTER);
              node.y = clampNumber(node.y + node.vy, GRAPH_PADDING - GRAPH_DRAG_GUTTER, world.height - GRAPH_PADDING + GRAPH_DRAG_GUTTER);
              // The centre node is pinned only while the pointer is down; after
              // release it settles like the rest of the local neighbourhood.
            }
            paint();
            if (alpha > 0.03 && frame < 90) rafRef.current = requestAnimationFrame(step);
          };
          rafRef.current = requestAnimationFrame(step);
        };

        const onPointerDown = (node, index, evt) => {
          if (evt.button !== undefined && evt.button !== 0) return;
          // Ctrl/Cmd turns a node grab into canvas panning (prevents accidental moves).
          if (evt.ctrlKey || evt.metaKey) {
            startPan(evt);
            evt.stopPropagation?.();
            return;
          }
          const position = positions[index];
          if (!position) return;
          const point = toSvg(evt);
          dragRef.current = {
            id: node.id,
            index,
            pointerId: evt.pointerId,
            offsetX: position.x - point.x,
            offsetY: position.y - point.y,
            moved: false,
            startX: evt.clientX,
            startY: evt.clientY,
          };
          // Pinned for the duration of the drag: the force pass skips it, so the
          // pointer position always wins.
          position.pinned = true;
          position.vx = 0;
          position.vy = 0;
          try {
            evt.currentTarget.setPointerCapture(evt.pointerId);
          } catch {
            // Pointer capture is best-effort (older engines); the move handler
            // still works while the pointer stays over the SVG.
          }
          evt.preventDefault?.();
        };

        const onPointerMove = (evt) => {
          // v1.5.6: Ctrl+drag pans the canvas; plain drag moves a node.
          if (panMove(evt)) return;
          const drag = dragRef.current;
          if (!drag || drag.pointerId !== evt.pointerId) return;
          if (!drag.moved) {
            const dx = evt.clientX - drag.startX;
            const dy = evt.clientY - drag.startY;
            if (dx * dx + dy * dy < 16) return; // < 4px: still a click, not a drag
            drag.moved = true;
          }
          const point = toSvg(evt);
          const position = positions[drag.index];
          // The node follows the pointer and may leave the visible frame: the only
          // limit is the world plus a gutter, so nothing is permanently lost.
          position.x = clampNumber(point.x + drag.offsetX, GRAPH_PADDING - GRAPH_DRAG_GUTTER, world.width - GRAPH_PADDING + GRAPH_DRAG_GUTTER);
          position.y = clampNumber(point.y + drag.offsetY, GRAPH_PADDING - GRAPH_DRAG_GUTTER, world.height - GRAPH_PADDING + GRAPH_DRAG_GUTTER);
          position.vx = 0;
          position.vy = 0;
          paint();
        };

        const endDrag = (evt) => {
          if (endPan(evt)) return;
          const drag = dragRef.current;
          if (!drag || drag.pointerId !== evt.pointerId) return;
          dragRef.current = null;
          const dragged = positions[drag.index];
          if (dragged) dragged.pinned = false;
          try {
            evt.currentTarget.releasePointerCapture(evt.pointerId);
          } catch {
            // already released
          }
          if (!drag.moved) {
            // A click selects/toggles the label; a drag never does.
            setFocus((prev) => (prev === drag.id ? null : drag.id));
            return;
          }
          relaxAround(drag.id);
        };

        if (allNodes.length === 0) {
          return h('div', { style: { ...cardStyle, color: palette.muted, fontSize: 'var(--mem-fs-body)' } }, '暂无图谱：维护完成后由日志（去墓碑）离线生成。');
        }

        return h(
          'div',
          {
            ref: wrapRef,
            className: 'hp-graph',
            style: {
              ...cardStyle,
              '--hip-glow-strong': colors.strong,
              '--hip-glow-weak': colors.weak,
              '--hip-glow-capture': colors.capture,
            },
          },
          h('style', null, GRAPH_STYLE),
          h(
            'div',
            { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 'var(--mem-4)', flexWrap: 'wrap', marginBottom: 6 } },
            h('div', { style: { fontSize: 'var(--mem-fs-body)', fontWeight: 600 } }, '知识图谱'),
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 'var(--mem-4)', flexWrap: 'wrap' } },
              h(
                'div',
                { style: bodyMutedStyle, title: '空白处拖拽平移；Ctrl + 滚轮缩放；双击空白或点「适应视图」回到全貌' },
                '拖拽平移 · Ctrl 滚轮缩放',
              ),
              h(
                'button',
                { type: 'button', onClick: fitToContent, style: toggleStyle(false), title: '缩放到刚好看见整张图谱' },
                '适应视图',
              ),
              h(
                'div',
                { style: bodyMutedStyle, title: Number(graph.droppedNodes) > 0 ? '节点上限可在设置 → 图谱与光效里调整' : '当前显示全部节点' },
                `${fmtNumber(graph.nodeCount)}/${fmtNumber(graph.totalNodes || graph.nodeCount)} 节点 · ${fmtNumber(graph.edgeCount)} 边${graph.truncated ? '（已截断）' : ''}`,
              ),
              Number(graph.droppedNodes) > 0
                ? h('div', { style: { ...labelStyle, marginBottom: 0, color: palette.warn } }, `+${fmtNumber(graph.droppedNodes)} 节点未显示（按事件数从少到多隐藏）`)
                : null,
              ghostNodes.length > 0
                ? h(
                    'div',
                    {
                      style: { display: 'flex', gap: 'var(--mem-2)' },
                      title: '仅活跃 = 只看当前图谱；历史全貌 = 叠加宽限期内的幽灵节点（半透明、虚线、挂在父 root 下）',
                    },
                    h(
                      'button',
                      { type: 'button', 'aria-pressed': history ? 'false' : 'true', onClick: () => setHistory(false), style: toggleStyle(!history) },
                      '仅活跃',
                    ),
                    h(
                      'button',
                      { type: 'button', 'aria-pressed': history ? 'true' : 'false', onClick: () => setHistory(true), style: toggleStyle(history) },
                      `历史全貌 · ${fmtNumber(ghostNodes.length)}`,
                    ),
                  )
                : null,
            ),
          ),
          h(
            'svg',
            {
              ref: svgRef,
              width: '100%',
              height,
              viewBox: `0 0 ${width} ${height}`,
              // v1.10.35 (UI 阶段 4): the canvas is a picture of a graph, so it announces
              // itself as one instead of being an unlabelled <svg>.
              role: 'img',
              'aria-label': `知识图谱：${nodes.length} 个节点、${edges.length} 条边`,
              style: { display: 'block', touchAction: 'none', background: canvasBackground, borderRadius: 'var(--mem-r-sm)' },
              onPointerDown: (evt) => {
                // Empty canvas: plain drag pans, no modifier needed.
                if (evt.target === evt.currentTarget) startPan(evt);
              },
              onPointerMove,
              onPointerUp: endDrag,
              onPointerCancel: endDrag,
              onDoubleClick: (evt) => {
                if (evt.target === evt.currentTarget) resetView();
              },
            },
            h('g', { ref: groupRef, transform: 'translate(0, 0) scale(1)' },
            // The dashed frame is the layout world: everything inside is reachable
            // by dragging, and it grows with the node count instead of clipping.
            h('rect', {
              key: 'world',
              x: 0,
              y: 0,
              width: world.width,
              height: world.height,
              fill: 'none',
              stroke: palette.border,
              strokeDasharray: '6 6',
              opacity: 0.5,
              pointerEvents: 'none',
            }),
            // Edges first, and only when BOTH endpoints are painted: no dangling lines.
            allEdges.map((edge, i) => {
              const a = byId.get(edge.source);
              const b = byId.get(edge.target);
              if (!a || !b) return null;
              const ai = indexOfId.get(edge.source);
              const bi = indexOfId.get(edge.target);
              if (ai >= revealed || bi >= revealed) return null;
              return h('line', {
                key: `e${i}`,
                ref: (el) => {
                  lineEls.current[i] = el;
                },
                x1: a.x,
                y1: a.y,
                x2: b.x,
                y2: b.y,
                stroke: edge.ghost ? palette.warn : palette.border,
                strokeDasharray: edge.ghost ? '3 4' : undefined,
                strokeWidth: Math.min(2.5, 0.4 + (edge.weight || 1) * 0.25),
                opacity: edge.ghost ? 0.7 : 0.8,
                // Smooth fade in/out: the coordinate is already frozen, only alpha moves.
                style: edge.ghost ? { opacity: history ? 0.7 : 0, transition: 'opacity 420ms ease' } : undefined,
              });
            }),
            allNodes.map((node, i) => {
              if (i >= revealed) return null;
              const position = positions[i];
              if (!position) return null;
              const ghost = node.ghost === true;
              const ghostRoot = node.ghostRoot === true;
              const radius = computeRadius(node, maxWeight);
              const core = !ghost && !ghostRoot && i < 5;
              const active = focus === node.id;
              return h(
                'g',
                {
                  key: node.id,
                  ref: (el) => {
                    nodeEls.current[i] = el;
                  },
                  transform: `translate(${position.x}, ${position.y})`,
                  'data-node-id': node.id,
                  style: {
                    cursor: 'grab',
                    touchAction: 'none',
                    opacity: ghost || ghostRoot ? (history ? 1 : 0) : 1,
                    transition: 'opacity 420ms ease',
                    pointerEvents: ghost || ghostRoot ? (history ? 'auto' : 'none') : 'auto',
                  },
                  onPointerDown: (evt) => onPointerDown(node, i, evt),
                  onPointerEnter: () => setFocus(node.id),
                  onPointerLeave: () => {
                    if (!dragRef.current) setFocus(null);
                  },
                },
                ghost
                  ? h('title', null, `幽灵节点 ${node.path}${node.graceUntil ? ' · 宽限期至 ' + fmtTime(node.graceUntil) : ''}：仅元数据，不注入正文`)
                  : null,
                h('circle', {
                  r: radius + 6,
                  fill: 'transparent', // larger hit target, invisible
                }),
                h('circle', {
                  className: 'hp-dot',
                  r: radius,
                  fill: ghost ? 'rgba(217,155,43,0.22)' : ghostRoot ? 'transparent' : active ? palette.accent : 'rgba(79,140,255,0.55)',
                  stroke: ghost || ghostRoot ? palette.warn : palette.border,
                  strokeDasharray: ghost || ghostRoot ? '4 3' : undefined,
                  strokeWidth: 1,
                }),
                (core || active || (history && (ghost || ghostRoot))) &&
                  h(
                    'text',
                    { x: radius + 4, y: 4, fill: palette.text, style: { fontSize: 'var(--mem-fs-caption)', pointerEvents: 'none' } },
                    ghost ? `${node.label} · 幽灵` : node.label,
                  ),
              );
            }),
            ),
          ),
          h('div', { className: 'mem-hide-narrow', style: { ...labelStyle, marginTop: 6, marginBottom: 0 } }, '空白处拖拽平移 · Ctrl+滚轮缩放 · 双击空白或「适应视图」回到全貌；拖拽节点可移动，节点能被拖出可见范围（画布不会跟着跑，点「适应视图」就能把它找回来）；单击查看标签；核心节点常显。虚线框是布局边界，随节点数自动扩大。最近 recall 命中的标签会亮起，相邻标签弱亮。幽灵节点＝宽限期内的层级记忆，仅在"历史全貌"可见（半透明、虚线、挂在父 root 下）。'),
        );
      }

      // ---- panel -------------------------------------------------------------

      // Shared small-button style for the selector/transfer dialog.
      const smallButtonStyle = {
        padding: '4px 10px',
        borderRadius: 'var(--mem-r-md)',
        border: `1px solid ${palette.border}`,
        background: 'transparent',
        color: palette.text,
        cursor: 'pointer',
        fontSize: 'var(--mem-fs-sm)',
      };
      const compactInputStyle = {
        width: 120,
        padding: '4px 8px',
        borderRadius: 'var(--mem-r-md)',
        border: `1px solid ${palette.border}`,
        background: 'transparent',
        color: palette.text,
        fontSize: 'var(--mem-fs-sm)',
      };

      /** Live progress for a UI-triggered PHYSICAL dataDir migration (A/B copy). */
      function MigrationCard(props) {
        const migration = props.migration || {};
        const total = Number(migration.totalBytes) || 0;
        const copied = Number(migration.copiedBytes) || 0;
        const percent = total > 0 ? Math.min(100, Math.round((copied / total) * 100)) : 0;
        const failed = migration.status === 'failed';
        return h(
          'div',
          { style: { ...cardStyle, borderColor: failed ? palette.danger : palette.accent } },
          h('div', { style: { fontWeight: 600, marginBottom: 6, color: failed ? palette.danger : palette.text } }, failed ? '数据迁移失败（旧目录仍在使用）' : '正在迁移数据目录…'),
          h('div', { style: { ...bodyMutedStyle, marginBottom: 6 } }, `${migration.from ?? '—'} → ${migration.to ?? '—'}（${migration.phase ?? 'copying'}）`),
          h(
            'div',
            { style: { height: 8, borderRadius: 'var(--mem-r-pill)', background: palette.border, overflow: 'hidden', marginBottom: 6 } },
            h('div', { style: { width: `${percent}%`, height: '100%', background: failed ? palette.danger : palette.accent, transition: 'width 400ms ease' } }),
          ),
          h(
            'div',
            { style: bodyMutedStyle },
            failed
              ? `${migration.error?.code ?? 'MEM_E_MIGRATION_IO'}: ${migration.error?.message ?? ''}`
              : `${percent}% · 迁移期间记忆写入暂停，完成后自动切换；旧目录保留为备份`,
          ),
        );
      }

      /**
       * v1.9.0: the layered view (session / project / public) as a read-only strip.
       *
       * Three rules, on purpose:
       *   1. It only EXISTS when the host reports `capabilities.layers === true`.
       *      A host without that handshake (or without the orchestrator) renders
       *      nothing here — the directory selector above stays the only switcher.
       *   2. It never switches anything. The layer a conversation belongs to is the
       *      orchestrator's decision (`bindSession`), not a dropdown in this panel.
       *      The strip shows WHICH DIRECTORY each layer means, so a person can see
       *      where the memory actually lives.
       *   3. A failed poll is silent: a hint that cannot be fetched must not turn a
       *      working panel into an error screen.
       */
      const LAYER_LABEL = Object.freeze({
        session: '当前会话',
        project: '项目',
        public: '全局',
      });
      const LAYER_HINT = Object.freeze({
        session: '只属于这一次对话的目录；worker 也在这里',
        project: '这个工作区共享的目录',
        public: '所有项目都能看到的目录',
      });
      const LAYER_POLL_MS = 10_000;

      function useLayers({ enabled, sessionId }) {
        const [state, setState] = React.useState({ layers: [], reason: null, available: false, error: null });
        React.useEffect(() => {
          if (!enabled) {
            setState({ layers: [], reason: null, available: false, error: null });
            return undefined;
          }
          let cancelled = false;
          const load = async () => {
            const query = new URLSearchParams();
            if (sessionId) query.set('sessionId', sessionId);
            const suffix = query.toString() ? `?${query.toString()}` : '';
            try {
              const { status, body } = await getJson(`${API.layers}${suffix}`);
              if (cancelled) return;
              if (status === 200 && body && body.ok) {
                setState({
                  layers: Array.isArray(body.layers) ? body.layers : [],
                  reason: body.reason ?? null,
                  available: body.available === true,
                  error: null,
                });
                return;
              }
              // A route that is not mounted yet (old host) or a 503 is "no layers",
              // not a failure the panel should shout about.
              setState({ layers: [], reason: body?.reason ?? null, available: false, error: null });
            } catch (error) {
              if (!cancelled) setState((prev) => ({ ...prev, error: error?.message ?? 'fetch failed' }));
            }
          };
          load();
          const timer = setInterval(load, LAYER_POLL_MS);
          return () => {
            cancelled = true;
            clearInterval(timer);
          };
        }, [enabled, sessionId]);
        return state;
      }

      /**
       * v1.9.4: `[Context: 533k / 1049k (51%) | Handoff 阈值: 629k | 状态: 正常]`
       *
       * Deliberately plain: no progress bar, no colour-coded drama. The three numbers
       * are what decides whether a conversation survives, and "状态" is the only place
       * a degraded handoff is announced in the panel.
       */
      function minimalContextLine(session) {
        const row = session || {};
        const used = Number(row.tokens ?? 0);
        const limit = Number(row.nativeTokenLimit ?? 0);
        const thresholdRatio = Number.isFinite(row.threshold) ? row.threshold : 0.6;
        const handoffAt = Math.round(thresholdRatio * limit);
        const pct = limit > 0 ? Math.round((used / limit) * 100) : 0;
        const k = (value) => `${Math.round(Number(value) / 1000)}k`;
        const status = row.handoffDegraded
          ? '降级运行（已切换至底层标签索引）'
          : row.handoffActive
            ? '已交接'
            : row.rolloverDue
              ? '待交接'
              : '正常';
        return `[Context: ${k(used)} / ${k(limit)} (${pct}%) | Handoff 阈值: ${k(handoffAt)} | 状态: ${status}]`;
      }

      /** Shorten a physical path for display: keep the tail, never the whole drive path. */
      function shortenLayerDir(dir) {
        const text = String(dir ?? '');
        if (text.length <= 42) return text;
        return `…${text.slice(text.length - 41)}`;
      }

      function LayerStrip(props) {
        const { layers, reason, sessionId } = props;
        if (!Array.isArray(layers) || layers.length === 0) {
          // Explain WHY there is nothing: "no orchestrator" and "you turned it off"
          // are different situations and a bare empty box implies neither.
          const why =
            reason === 'orchestrator-missing'
              ? '未安装 dsh-orchestrator，当前只有单一目录（装上后这里会出现「会话 / 项目 / 全局」三层）'
              : reason === 'disabled-by-config'
                ? '分层已在配置中关闭（features.layers=false），引擎按严格单目录运行'
                : '分层尚未就绪';
          return h('div', { style: bodyMutedStyle }, why);
        }
        return h(
          'div',
          { style: { display: 'flex', gap: 'var(--mem-4)', flexWrap: 'wrap', alignItems: 'stretch' } },
          layers.map((entry) =>
            h(
              'div',
              {
                key: entry.layer,
                title: `${LAYER_HINT[entry.layer] ?? ''}\n${entry.dir ?? ''}`,
                style: {
                  flex: '1 1 180px',
                  border: `1px solid ${entry.exists ? palette.border : palette.warn}`,
                  borderRadius: 'var(--mem-r-md)',
                  padding: '6px 10px',
                  background: 'rgba(127,127,127,0.05)',
                },
              },
              h(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: 'var(--mem-3)' } },
                h('span', { style: { fontSize: 'var(--mem-fs-sm)', fontWeight: 600 } }, LAYER_LABEL[entry.layer] ?? entry.layer),
                h(
                  'span',
                  { style: { fontSize: 'var(--mem-fs-caption)', color: entry.exists ? palette.muted : palette.warn } },
                  entry.exists ? '有数据' : '尚未写入',
                ),
              ),
              h(
                'div',
                {
                  style: {
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                    fontSize: 'var(--mem-fs-caption)',
                    color: palette.muted,
                    marginTop: 2,
                    wordBreak: 'break-all',
                  },
                },
                shortenLayerDir(entry.dir),
              ),
            ),
          ),
          sessionId
            ? null
            : h('div', { style: { ...labelStyle, flexBasis: '100%', marginBottom: 0 } }, '当前没有会话上下文：只显示项目层与全局层'),
        );
      }

      /**
       * SpaceSelector (UI_TASK_2): the global, header-mounted space switcher.
       *
       * Mount: MemoryPanel renders it in the panel header (the "main" slot is the
       * global surface a person sees for memory). Selection is app-global state
       * (spaceStore + 'space-changed' bus event), NOT a per-panel local: the
       * settings slot follows it too.
       *
       * Routing: every read hook appends `?space=<id>` (stats/graph/memories) and
       * the backend routes to that physical store, so memory list, graph and the
       * L1/L2/L3 counters are strictly isolated per space — never blended.
       *
       * Creating a space is EMPTY-store creation, never a copy: business-data
       * transfer remains the separate, double-consent flow below.
       */
      function SpaceSelector(props) {
        const entries = Array.isArray(props.spaces) && props.spaces.length > 0 ? props.spaces : [DEFAULT_SPACE_ID];
        const [creating, setCreating] = React.useState(false);
        const [name, setName] = React.useState('');
        const [status, setStatus] = React.useState(null);
        const [busy, setBusy] = React.useState(false);
        // Capability handshake: an old host that does not serve /spaces is detected
        // BEFORE a request is made, so the 404 incident cannot repeat.
        const handshake = props.payload || { capabilities: props.capabilities };
        const caps = (handshake && handshake.capabilities) || null;
        // v1.5.6: silently disappear when multi-space is not a live capability
        // (no dsh-orchestrator, or an old host). No empty selector, no disabled
        // button, no warning noise in the panel.
        if (!caps || caps.spaces !== true) return null;
        // v1.9.3: the create/delete affordances are gone; the guards stay so an
        // older bundle reading this one keeps its handshake semantics.
        const availability = spaceCreateAvailable(handshake);
        const deleteAvailable = spaceDeleteAvailable(handshake);

        // v1.9.3: the create/delete handlers were DELETED, not disabled. Store
        // lifecycle belongs to dsh-layers-orchestrator, so keeping a working
        // "delete" code path here would only invite a future caller to re-expose a
        // route that answers 405.

        return h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 'var(--mem-4)', flexWrap: 'wrap' } },
          h('span', { style: bodyMutedStyle }, '当前空间'),
          h(
            'select',
            {
              value: props.value,
              onChange: (event) => props.onChange(event.target.value),
              title: '全局空间选择器：切换后记忆列表、图谱与 L1/L2/L3 状态都跟随该空间（后端按 ?space= 路由隔离）',
              style: { padding: '4px 8px', borderRadius: 'var(--mem-r-md)', border: `1px solid ${palette.border}`, background: 'transparent', color: palette.text, fontSize: 'var(--mem-fs-sm)' },
            },
            entries.map((id) => h('option', { key: id, value: id }, `${spaceLabel(id)}（${id}）`)),
          ),
          // v1.9.3: creating and deleting a physical store is the orchestrator's
          // job. The panel says so once, quietly, instead of offering buttons that
          // can only answer 405.
          h(
            'span',
            { style: bodyMutedStyle },
            '存储目录的生命周期由 dsh-layers-orchestrator 负责（这里只切换、不新建/删除）',
          ),
          status
            ? h(
                'span',
                { style: { fontSize: 'var(--mem-fs-caption)', color: status.tone === 'error' ? palette.danger : palette.accent, maxWidth: 420 } },
                status.text,
              )
            : null,
        );
      }

      /**
       * CrossSpaceTransferUI (UI_TASK_3): the ONLY business-data transfer flow.
       *
       * User checks rows in the current space -> "移动到…" -> this dialog.
       *   STEP 1 states the intent: "即将向 [目标空间] 发起迁移请求".
       *   STEP 2 is the SECOND explicit confirmation required by
       *          context.requireExplicitConsentForTransfer; only then does the
       *          request carry `user_approved: true`.
       *
       * There is deliberately NO free-text `target_space_id` input: the target is
       * a dropdown of known spaces created by the SpaceSelector.
       *
       * The engine gate is the backstop: even if this dialog were bypassed, a call
       * without user_approved gets MEM_E_REQUIRE_USER_CONSENT (agent tools and a
       * raw POST both), so a bottom-level API cannot move memories by itself.
       */
      function CrossSpaceTransferUI(props) {
        const targets = (Array.isArray(props.spaces) ? props.spaces : []).filter((id) => id !== props.sourceSpace);
        const [target, setTarget] = React.useState(targets[0] || '');
        const [mode, setMode] = React.useState('copy');
        const [step, setStep] = React.useState(1);
        const [busy, setBusy] = React.useState(false);
        const [status, setStatus] = React.useState(null);
        const count = Array.isArray(props.eventIds) ? props.eventIds.length : 0;

        const submit = async () => {
          if (!target) {
            setStatus({ tone: 'error', text: '请先选择一个目标空间（可在顶部 ＋ 新建空间）' });
            return;
          }
          setBusy(true);
          setStatus(null);
          try {
            // STEP 2 happened in the UI; `user_approved:true` is the explicit human
            // grant the engine requires. No other path in this component can send it.
            const { status: httpStatus, body } = await getJson(API.transfer, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                event_ids: props.eventIds,
                target_space_id: target,
                transfer_mode: mode,
                source_space_id: props.sourceSpace,
                user_approved: true,
              }),
            });
            if (body && body.ok === true) {
              setStatus({ tone: 'ok', text: `已完成${mode === 'move' ? '剪切' : '复制'}迁移：${count} 条 → ${target}` });
              if (typeof props.onDone === 'function') props.onDone(body, { target, mode });
            } else {
              const error = (body && body.error) || {};
              setStatus({ tone: 'error', text: `${error.code || 'MEM_E_TRANSFER'}: ${error.message || `HTTP ${httpStatus}`}` });
            }
          } catch (error) {
            setStatus({ tone: 'error', text: String((error && error.message) || error) });
          } finally {
            setBusy(false);
          }
        };

        return h(
          'div',
          {
            style: {
              marginTop: 8,
              padding: 12,
              border: `1px solid ${step === 2 ? palette.warn : palette.border}`,
              borderRadius: 'var(--mem-r-lg)',
              background: 'rgba(127,127,127,0.04)',
            },
          },
          h('div', { style: { fontSize: 'var(--mem-fs-body)', fontWeight: 600, marginBottom: 'var(--mem-3)' } }, step === 1 ? '移动到其他空间' : '二次确认 · 安全红线'),
          h(
            'div',
            { style: { ...labelStyle, marginBottom: 8 } },
            step === 1
              ? `即将向 [${target || '未选择'}] 发起迁移请求（${count} 条记忆，来源 ${props.sourceSpace}）。`
              : `再次确认：将把 ${count} 条记忆从 [${props.sourceSpace}] 迁移到 [${target}]。这会触发 requireExplicitConsentForTransfer 的显式用户授权，确认后不可由 AI 撤销。`,
          ),
          step === 1
            ? h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: 'var(--mem-4)' } },
                targets.length === 0
                  ? h('div', { style: bodyMutedStyle }, '没有其他空间可迁移：请先在顶部「＋ 新建空间」。')
                  : h(
                      'label',
                      { style: { display: 'flex', alignItems: 'center', gap: 'var(--mem-4)', fontSize: 'var(--mem-fs-sm)' } },
                      '目标空间',
                      h(
                        'select',
                        {
                          value: target,
                          onChange: (event) => setTarget(event.target.value),
                          style: { padding: '4px 8px', borderRadius: 'var(--mem-r-md)', border: `1px solid ${palette.border}`, background: 'transparent', color: palette.text, fontSize: 'var(--mem-fs-sm)' },
                        },
                        targets.map((id) => h('option', { key: id, value: id }, `${spaceLabel(id)}（${id}）`)),
                      ),
                    ),
                h(
                  'div',
                  { style: { display: 'flex', gap: 'var(--mem-4)' } },
                  ['copy', 'move'].map((entry) =>
                    h(
                      'button',
                      {
                        key: entry,
                        type: 'button',
                        onClick: () => setMode(entry),
                        style: mode === entry ? { ...smallButtonStyle, borderColor: palette.accent, color: palette.accent } : smallButtonStyle,
                      },
                      entry === 'copy' ? '复制' : '剪切',
                    ),
                  ),
                ),
                h(
                  'div',
                  { style: { display: 'flex', gap: 'var(--mem-4)' } },
                  h('button', { type: 'button', style: smallButtonStyle, onClick: () => props.onClose() }, '取消'),
                  h(
                    'button',
                    { type: 'button', style: smallButtonStyle, onClick: () => setStep(2), disabled: !target || count === 0 },
                    '下一步',
                  ),
                ),
              )
            : h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: 'var(--mem-4)' } },
                // Destructive mode gets its own second warning INSIDE the second
                // confirmation step: cut parks the source in the two-phase
                // pending-delete queue (restore is possible until the deadline).
                mode === 'move'
                  ? h(
                      'div',
                      { style: { fontSize: 'var(--mem-fs-sm)', color: palette.warn } },
                      '剪切会使源空间数据进入两阶段待删队列（宽限期后可 restore），确定继续？',
                    )
                  : null,
                h(
                  'div',
                  { style: { display: 'flex', gap: 'var(--mem-4)' } },
                  h('button', { type: 'button', style: smallButtonStyle, onClick: () => setStep(1), disabled: busy }, '返回'),
                  h(
                    'button',
                    { type: 'button', style: { ...smallButtonStyle, borderColor: palette.warn }, onClick: submit, disabled: busy },
                    busy ? '迁移中…' : '确认并授权迁移',
                  ),
                ),
              ),
          status
            ? h('div', { style: { marginTop: 8, fontSize: 'var(--mem-fs-sm)', color: status.tone === 'error' ? palette.danger : palette.accent } }, status.text)
            : null,
        );
      }

      
/** v1.13.0: first-run "收录本会话" — choose layers, then import once. */
      function SessionIngestCard({ sessionId }) {
        // 不花 token 的层一起上；只有 Dream（LLM 蒸馏）需要单独勾选。
        const TARGETS = [{ id: 'dream', label: 'Dream 蒸馏（消耗 token）' }];
        const [selected, setSelected] = React.useState({ dream: false });
        const [busy, setBusy] = React.useState(false);
        const [message, setMessage] = React.useState('');
        const [sessions, setSessions] = React.useState([]);
        const [picked, setPicked] = React.useState(sessionId || '');
        React.useEffect(() => {
          let alive = true;
          fetch(API.ingestSessions).then((r) => r.json()).then((body) => {
            if (!alive || !body || body.ok === false) return;
            const list = Array.isArray(body.sessions) ? body.sessions : [];
            setSessions(list);
            setPicked((current) => current || (list[0] ? list[0].id : ''));
          }).catch(() => {});
          return () => { alive = false; };
        }, []);
        const toggle = (id) => setSelected((prev) => ({ ...prev, [id]: !prev[id] }));
        const run = async () => {
          const chosen = ['raw', 'tags', 'diary', 'monthly', ...TARGETS.filter((target) => selected[target.id]).map((target) => target.id)];
          const targetSession = picked || sessionId;
          if (!targetSession) { setMessage('没有选择会话，无法收录'); return; }
          setBusy(true);
          setMessage('');
          try {
            const response = await fetch(API.ingestSession, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ sessionId: targetSession, targets: chosen }),
            });
            const body = await response.json().catch(() => ({}));
            if (!response.ok || body.ok === false) {
              setMessage('失败：' + (body.reason || body.error?.message || ('HTTP ' + response.status)));
            } else {
              setMessage('已收录 ' + body.turns + ' 回合：标签 ' + body.remembered + ' 条、raw ' + body.rawWritten + ' 条');
            }
          } catch (error) {
            setMessage('失败：' + String(error?.message ?? error));
          } finally {
            setBusy(false);
          }
        };
        return h(
          'div',
          { style: { ...cardStyle, marginTop: 'var(--mem-4)' } },
          h('div', { style: { fontSize: 'var(--mem-fs-body)', fontWeight: 600, marginBottom: 6 } }, '收录本会话（首次使用）'),
          h('div', { style: { ...labelStyle, marginBottom: 'var(--mem-2)' } }, 'raw、标签、日记、月记默认一起收录（不花 token）；只有 Dream 蒸馏需要单独勾选。'),
          h(
            'div',
            { style: { display: 'flex', gap: 'var(--mem-2)', alignItems: 'center', flexWrap: 'wrap', marginBottom: 'var(--mem-3)' } },
            h('span', { style: labelStyle }, '选择会话：'),
            h(
              'select',
              { value: picked, onChange: (event) => setPicked(event.target.value), style: { ...smallButtonStyle, maxWidth: '100%' } },
              (picked === sessionId && sessionId ? [h('option', { key: 'current', value: sessionId }, '当前会话（' + String(sessionId).replace(/^session-/, '').slice(0, 8) + '）')] : []),
              ...sessions.filter((item) => item.id !== sessionId).map((item) =>
                h('option', { key: item.id, value: item.id }, (item.workspace ? item.workspace + ' · ' : '') + new Date(item.updatedAt).toLocaleString() + ' · ' + item.id.slice(0, 8)),
              ),
            ),
          ),
          h(
            'div',
            { style: { display: 'flex', gap: 'var(--mem-4)', flexWrap: 'wrap', marginBottom: 'var(--mem-3)' } },
            ...TARGETS.map((target) =>
              h(
                'label',
                { key: target.id, style: { display: 'inline-flex', gap: 'var(--mem-2)', alignItems: 'center', fontSize: 'var(--mem-fs-small)' } },
                h('input', { type: 'checkbox', checked: selected[target.id] === true, onChange: () => toggle(target.id) }),
                target.label,
              ),
            ),
          ),
          h(
            'div',
            { style: { display: 'flex', gap: 'var(--mem-3)', alignItems: 'center', flexWrap: 'wrap' } },
            h('button', { type: 'button', disabled: busy, onClick: run, style: smallButtonStyle }, busy ? '收录中…' : '开始收录'),
            message ? h('span', { style: hintStyle }, message) : null,
          ),
        );
      }

      // v1.17.1 — work mode switch + task dossier display/edit (L0 outline).
      // v1.19.1 (P2 M1) — human conflict-review list: heuristic candidates only; human decides.
function ConflictReviewPanel() {
  const [view, setView] = React.useState({ counts: null, pairs: [] });
  const [filter, setFilter] = React.useState('pending');
  const [busy, setBusy] = React.useState(false);
  const [msg, setMsg] = React.useState('');

  const refresh = React.useCallback((nextFilter) => {
    fetch(API.conflictReview + '?state=' + encodeURIComponent(nextFilter || filter))
      .then((r) => r.json())
      .then((b) => {
        if (b && b.ok) { setView(b); setMsg(''); }
        else setMsg('读取失败：' + ((b && b.error && b.error.code) || '?'));
      })
      .catch(() => setMsg('读取失败'));
  }, [filter]);

  React.useEffect(() => { refresh(filter); }, [filter]);

  const act = (body, okText) => {
    if (busy) return;
    setBusy(true);
    setMsg('');
    fetch(API.conflictReview, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
      .then((r) => r.json())
      .then((b) => {
        if (!b || !b.ok) {
          setMsg('操作失败：' + ((b && b.error && (b.error.code || b.error.message)) || '?'));
          return;
        }
        if (okText) setMsg(typeof okText === 'function' ? okText(b) : okText);
        refresh(filter);
      })
      .catch(() => setMsg('操作失败'))
      .finally(() => setBusy(false));
  };

  const counts = view.counts || { pending: 0, rejected: 0, resolved: 0, total: 0 };
  const llmOn = !!(view.settings && view.settings.llmEnabled);
  const labels = { pending: '待复核', weak: '弱候选', rejected: '已驳回', resolved: '已解决', all: '全部' };
  return h(
    'div',
    { style: { ...cardStyle, marginBottom: 'var(--mem-3)' } },
    h('div', { style: { fontSize: 'var(--mem-fs-body)', fontWeight: 600 } }, '冲突复核'),
    h(
      'div',
      { style: { ...bodyMutedStyle, marginBottom: 'var(--mem-3)' } },
      '本地词面启发式只列候选，不会自动标错。确认哪条说错了 → 把它标错（quarantine，不删原文）；「不是矛盾」→ 以后不再问这条。',
    ),
    h(
      'div',
      { style: { display: 'flex', gap: 'var(--mem-3)', flexWrap: 'wrap', alignItems: 'center', marginBottom: 'var(--mem-3)' } },
      h('button', { type: 'button', style: smallButtonStyle, disabled: busy, onClick: () => act({ action: 'scan' }, '扫描完成') }, '扫描全库'),
      ...['pending', 'weak', 'rejected', 'resolved', 'all'].map((f) =>
        h(
          'button',
          {
            key: f,
            type: 'button',
            style: { ...smallButtonStyle, ...(filter === f ? { borderColor: palette.accent, color: palette.accent } : {}) },
            onClick: () => setFilter(f),
          },
          labels[f] + ' ' + (f === 'all' ? (counts.total || 0) : f === 'pending' ? (counts.strong || 0) : f === 'weak' ? (counts.weak || 0) : (counts[f] || 0)),
        ),
      ),
      (counts.weak > 0 && filter === 'weak')
        ? h('button', { type: 'button', style: smallButtonStyle, disabled: busy, onClick: () => act({ action: 'reject-weak' }, '已批量驳回全部弱候选（可在「已驳回」恢复）') }, '批量驳回弱候选')
        : null,
      h(
        'label',
        { style: { ...bodyMutedStyle, display: 'flex', alignItems: 'center', gap: 'var(--mem-2)' } },
        h('input', { type: 'checkbox', checked: llmOn, disabled: busy, onChange: (e) => act({ action: 'llm-setting', enabled: e.target.checked }, e.target.checked ? '已开启 LLM 预审（只有点「LLM 预审待复核」才消耗 token）' : '已关闭 LLM 预审') }),
        'LLM 预审（可选，消耗 token）',
      ),
      (llmOn && counts.strong > 0 && filter === 'pending')
        ? h('button', { type: 'button', style: smallButtonStyle, disabled: busy, onClick: () => act({ action: 'llm-review', limit: 8 }, (b) => 'LLM 预审完成：' + b.reviewed + ' 对（仅供参考，不自动改 trust）') }, 'LLM 预审待复核')
        : null,
      msg ? h('span', { style: bodyMutedStyle }, msg) : null,
    ),
    (view.pairs || []).length === 0
      ? h('div', { style: bodyMutedStyle }, filter === 'pending' ? '没有待复核的强信号候选（点「扫描全库」生成）；只有数字不同的弱候选在「弱候选」里' : '无记录')
      : view.pairs.map((pair) =>
          h(
            'div',
            { key: pair.key, style: { borderTop: `1px solid ${palette.border}`, paddingTop: 'var(--mem-3)', marginTop: 'var(--mem-3)' } },
            h(
              'div',
              { style: { fontSize: 'var(--mem-fs-sm)', color: palette.muted } },
              `相似度 ${Number(pair.similarity || 0).toFixed(2)} · 信号 ${(pair.reasons || []).join(', ') || '数字不同'} · ${pair.state}${pair.resolvedWrong ? ' · 已标错 ' + String(pair.resolvedWrong).slice(0, 12) : ''}`,
            ),
            pair.llmVerdict
              ? h('div', { style: { fontSize: 'var(--mem-fs-caption)', color: palette.muted } },
                  `LLM 预审：${pair.llmVerdict.verdict}（置信 ${Number(pair.llmVerdict.confidence || 0).toFixed(2)}）${pair.llmVerdict.why ? ' · ' + pair.llmVerdict.why : ''} · 仅供参考，不自动采纳`)
              : null,
            ...['a', 'b'].map((side) =>
              h(
                'div',
                { key: side, style: { marginTop: 'var(--mem-2)' } },
                h(
                  'div',
                  { style: { fontSize: 'var(--mem-fs-caption)', color: palette.muted } },
                  `${side.toUpperCase()} · ${String(pair[side].eventId).slice(0, 12)} · ${pair[side].eventTime ? new Date(pair[side].eventTime).toLocaleString() : '—'}`,
                ),
                h('div', { style: { fontSize: 'var(--mem-fs-body)' } }, pair[side].snippet),
                h('div', { style: { fontSize: 'var(--mem-fs-caption)', color: palette.muted } }, (pair[side].tags || []).join(' ') || '无标签'),
              ),
            ),
            h(
              'div',
              { style: { display: 'flex', gap: 'var(--mem-3)', flexWrap: 'wrap', marginTop: 'var(--mem-3)' } },
              pair.state === 'pending'
                ? h('button', { type: 'button', style: smallButtonStyle, disabled: busy, onClick: () => act({ action: 'apply', key: pair.key, wrongEventId: pair.a.eventId }, '已把 A 标错') }, 'A 说错了（标错）')
                : null,
              pair.state === 'pending'
                ? h('button', { type: 'button', style: smallButtonStyle, disabled: busy, onClick: () => act({ action: 'apply', key: pair.key, wrongEventId: pair.b.eventId }, '已把 B 标错') }, 'B 说错了（标错）')
                : null,
              pair.state === 'pending'
                ? h('button', { type: 'button', style: smallButtonStyle, disabled: busy, onClick: () => act({ action: 'reject', key: pair.key }, '已驳回（以后不再出现）') }, '不是矛盾')
                : null,
              pair.state === 'rejected'
                ? h('button', { type: 'button', style: smallButtonStyle, disabled: busy, onClick: () => act({ action: 'reopen', key: pair.key }, '已恢复待复核') }, '恢复待复核')
                : null,
            ),
          ),
        ),
  );
}

function WorkModeCard({ sessionId }) {
        const [state, setState] = React.useState(null);
        const [draft, setDraft] = React.useState({});
        const [editing, setEditing] = React.useState(false);
        const [busy, setBusy] = React.useState(false);
        const [message, setMessage] = React.useState('');
        const [expanded, setExpanded] = React.useState(false);
        React.useEffect(() => {
          let alive = true;
          if (!sessionId) { setState({ mode: 'off' }); return undefined; }
          fetch(API.work + '?sessionId=' + encodeURIComponent(sessionId))
            .then((r) => r.json())
            .then((body) => {
              if (alive && body && body.ok !== false) { setState(body); setEditing(false); setMessage(''); }
            })
            .catch(() => {});
          return () => { alive = false; };
        }, [sessionId]);
        if (!sessionId || !state) return null;
        const enabled = state.mode === 'work';
        const post = async (payload, doneMessage) => {
          setBusy(true);
          setMessage('');
          try {
            const response = await fetch(API.work, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ sessionId, ...payload }),
            });
            const body = await response.json().catch(() => ({}));
            if (!response.ok || body.ok === false) {
              setMessage('失败：' + (body.error?.message || ('HTTP ' + response.status)));
              return false;
            }
            setState(body);
            setMessage(doneMessage || '');
            return true;
          } catch (error) {
            setMessage('失败：' + String(error?.message ?? error));
            return false;
          } finally {
            setBusy(false);
          }
        };
        const DETAIL_FIELDS = [['goal', '目标'], ['phase', '阶段'], ['done', '已完成'], ['next', '下一步'], ['decisions', '关键决定'], ['risks', '风险 / 未决'], ['files', '相关文件']];
        const startEdit = () => {
          const doc = state.doc || {};
          const details = doc.details || {};
          const detailDraft = {};
          for (const [key] of DETAIL_FIELDS) detailDraft['detail_' + key] = details[key] || '';
          setDraft({
            goal: doc.goal || '', phase: doc.phase || '',
            done: (doc.done || []).join('\n'), next: (doc.next || []).join('\n'),
            decisions: (doc.decisions || []).join('\n'), risks: (doc.risks || []).join('\n'),
            files: (doc.files || []).join('\n'),
            ...detailDraft,
          });
          setEditing(true);
        };
        const lines = (value) => String(value || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
        const save = async () => {
          // L1 details: non-empty saves; clearing an existing detail sends null (delete).
          const existing = (state.doc && state.doc.details) || {};
          const detailsPatch = {};
          for (const [key] of DETAIL_FIELDS) {
            const value = String(draft['detail_' + key] || '').trim();
            if (value) detailsPatch[key] = value;
            else if (existing[key]) detailsPatch[key] = null;
          }
          const ok = await post({
            action: 'update',
            patch: {
              goal: draft.goal || '', phase: draft.phase || '',
              done: lines(draft.done), next: lines(draft.next), decisions: lines(draft.decisions),
              risks: lines(draft.risks), files: lines(draft.files),
              details: detailsPatch,
            },
          }, '已保存任务档案');
          if (ok) setEditing(false);
        };
        const field = (label, key, multiline) => h(
          'label',
          { key, style: { display: 'flex', flexDirection: 'column', gap: 'var(--mem-2)', fontSize: 'var(--mem-fs-sm)', color: palette.muted } },
          label,
          multiline
            ? h('textarea', { rows: 2, value: draft[key] || '', onChange: (event) => setDraft({ ...draft, [key]: event.target.value }), style: { ...compactInputStyle, font: 'inherit' } })
            : h('input', { value: draft[key] || '', onChange: (event) => setDraft({ ...draft, [key]: event.target.value }), style: compactInputStyle }),
        );
        return h(
          'div',
          { style: { ...cardStyle, marginTop: 'var(--mem-4)' } },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 'var(--mem-3)', flexWrap: 'wrap' } },
            h('div', { style: { fontSize: 'var(--mem-fs-body)', fontWeight: 600 } }, '工作模式 · 任务大局图'),
            h(
              'button',
              {
                type: 'button',
                disabled: busy,
                onClick: () => post({ action: enabled ? 'off' : 'on' }, enabled ? '已关闭工作模式' : '已开启工作模式'),
                style: { ...smallButtonStyle, ...(enabled ? { borderColor: palette.accent, color: palette.accent } : {}) },
              },
              enabled ? '关闭工作模式' : '开启工作模式',
            ),
            enabled
              ? h(
                  'button',
                  { type: 'button', disabled: busy, onClick: editing ? () => setEditing(false) : startEdit, style: smallButtonStyle },
                  editing ? '取消编辑' : '编辑档案',
                )
              : null,
          ),
          h(
            'div',
            { style: { ...labelStyle, marginTop: 'var(--mem-2)' } },
            '开启后，每轮自动把当前会话的任务大局图（目标 / 阶段 / 已完成 / 下一步 / 关键决定 / 风险 / 相关文件）放进提示；细节仍用记忆检索。',
          ),
          enabled && !editing
            ? h(
                'div',
                { style: { marginTop: 'var(--mem-2)' } },
                h(
                  'div',
                  { style: { fontSize: 'var(--mem-fs-sm)', color: palette.muted, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } },
                  '目标：' + ((state.doc && state.doc.goal) || '—')
                    + ((state.doc && state.doc.phase) ? ' · 阶段：' + state.doc.phase : '')
                    + ' · 下一步 ' + (((state.doc && state.doc.next) || []).length) + ' 条',
                ),
                h(
                  'button',
                  { type: 'button', onClick: () => setExpanded(!expanded), style: { ...smallButtonStyle, marginTop: 'var(--mem-2)' } },
                  expanded ? '收起详情 ▴' : '展开详情 ▾',
                ),
                expanded
                  ? h('pre', { style: { whiteSpace: 'pre-wrap', fontSize: 'var(--mem-fs-sm)', margin: 'var(--mem-2) 0 0', fontFamily: 'inherit' } }, state.outline || '')
                  : null,
              )
            : null,
          enabled && editing
            ? h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: 'var(--mem-2)', marginTop: 'var(--mem-2)' } },
                field('目标', 'goal'),
                field('阶段', 'phase'),
                field('已完成（一行一条）', 'done', true),
                field('下一步（一行一条）', 'next', true),
                field('关键决定（一行一条）', 'decisions', true),
                field('风险 / 未决（一行一条）', 'risks', true),
                field('相关文件（一行一条）', 'files', true),
                h('div', { style: { ...labelStyle, marginTop: 'var(--mem-2)' } }, '展开详情（L1 · 选填）：每节一段长文，平时不进 L0 大纲，只有追问 / memory_expand pointer="work:<节>" 时才读到。'),
                ...DETAIL_FIELDS.map(([key, label]) => field('详情 · ' + label, 'detail_' + key, true)),
                h('div', null, h('button', { type: 'button', disabled: busy, onClick: save, style: smallButtonStyle }, '保存档案')),
              )
            : null,
          message ? h('div', { style: { ...labelStyle, marginTop: 'var(--mem-2)' } }, message) : null,
        );
      }

      function MemoryPanel() {
        // GLOBAL selection: one active space drives every read on this surface.
        const activeSpace = useActiveSpace();
        const state = useMemoryStats(activeSpace);
        const payload = state.payload;
        // The handshake decides, not HTTP and not `ok`: `state` is the protocol.
        const ready = state.state === 'ready';
        const limit = (payload && payload.config && payload.config.graphMaxEdges) || 500;
        const graphState = useGraph(limit, ready, activeSpace);
        // Search state is declared BEFORE the early returns: hooks must run in the
        // same order on every render (ready -> pending -> ready must not shift them).
        const [searchInput, setSearchInput] = React.useState('');
        const [searchQuery, setSearchQuery] = React.useState('');
        // v1.11.12 (P8.3): four cards are the daily read; the other three are診断 data and
        // live behind a toggle so the first screen stays short.
        const [statDetails, setStatDetails] = React.useState(false);
        // v1.11.22 (P8.3): 总览 / 图谱 / 记忆 三个 tab。display 切换而非卸载，保持 hooks 与滚动位置。
        const [panelTab, setPanelTab] = React.useState('overview');
        // v1.9.14: the drawer's tag rail drives THIS panel's search + graph filter.
        // Without this the rail is a second, decorative tag list.
        React.useEffect(() => {
          const onFocus = () => {
            const tag = tagFocusStore.tag;
            setSearchInput(typeof tag === 'string' ? tag : '');
            setSearchQuery(typeof tag === 'string' ? tag : '');
          };
          bus.addEventListener('tag-focus', onFocus);
          return () => bus.removeEventListener('tag-focus', onFocus);
        }, []);
        // Space-isolated memory list + selection for the regulated transfer flow.
        // Capability handshake (old host vs new client): only fetch /memories when
        // the host advertises it; otherwise show a version hint, never a 404.
        const capabilities = (payload && payload.capabilities) || null;
        const memoriesSupported = Boolean(capabilities && capabilities.memories === true);
        const [trustOpen, setTrustOpen] = React.useState(false);
        const [trustReload, setTrustReload] = React.useState(0);
        const [trustBusy, setTrustBusy] = React.useState(null);
        const [trustMsg, setTrustMsg] = React.useState('');
        const recent = useRecentMemories(ready, activeSpace, memoriesSupported, trustReload);
        const changeTrust = (eventId, action) => {
          if (trustBusy) return;
          setTrustBusy(eventId);
          setTrustMsg('');
          fetch(API.trust, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ eventId, action }) })
            .then((r) => r.json().then((body) => body, () => ({ ok: false })))
            .then((body) => {
              if (body && body.ok) {
                setTrustMsg(action === 'quarantine' ? '已标记为记错（不再参与召回），可在高级列表里点「恢复」' : '已恢复为正常记忆');
                setTrustReload((n) => n + 1);
              } else {
                setTrustMsg('操作失败：' + ((body && body.error && (body.error.message || body.error.code)) || '未知错误'));
              }
            })
            .catch((error) => setTrustMsg('网络错误：' + String(error)))
            .finally(() => setTrustBusy(null));
        };
        const [selectedIds, setSelectedIds] = React.useState([]);
        const [transferOpen, setTransferOpen] = React.useState(false);
        const [spaceList, setSpaceList] = React.useState(null);
        // v1.6.1: archive month details are collapsed by default (the summary cards
        // above already answer "how many / how much"); expanding is opt-in.
        const [archiveOpen, setArchiveOpen] = React.useState(false);
        // v1.9.0 layered view. v1.9.20 HOISTED above the phase early returns: it used
        // to be called after them, so the pending render ran N hooks and the ready
        // render ran N+2 — React error #310 ("rendered more hooks than during the
        // previous render"), the owner unmounted the panel, and the main column went
        // blank with no message. `enabled` keeps it idle on a host without layers.
        const layerState = useLayers({
          enabled: payload?.capabilities?.layers === true,
          sessionId: payload?.panel?.session?.sessionId ?? null,
        });

        if (state.state === 'migrating') {
          return h('div', { style: { padding: 16 } }, h(MigrationCard, { migration: payload?.migration ?? state.migration }));
        }
        if (!ready) {
          return h(
            'div',
            { style: { padding: 16, display: 'flex', flexDirection: 'column', gap: 'var(--mem-5)' } },
            h(PhaseCard, { payload, error: state.error, shellState: state.state, attempts: state.attempts, gaveUp: state.gaveUp }),
          );
        }

        const panel = payload.panel || {};
        const global = panel.global || {};
        const tokens = panel.tokens || {};
        const storage = panel.storage || {};
        const maintenance = panel.maintenance || {};
        const generations = panel.generations || {};
        const graphInfo = panel.graph || {};
        const tagTreeInfo = panel.tagTree || {};
        const rawInfo = panel.raw || {};
        const session = panel.session || null;
        const spaces = panel.spaces || null;
        const spaceIds = spaceList || (spaces && Array.isArray(spaces.ids) ? spaces.ids : [activeSpace]);
        const currentSpace = (spaces && spaces.current) || activeSpace;
        // The graph rendered is the FILTERED projection; with an empty query this
        // keeps the very same node/edge arrays, so no forced re-layout.
        const shownGraph = filterGraphByQuery(graphState.graph, searchQuery);
        const smallBtn = smallButtonStyle;
        const toggleSelected = (eventId) => {
          setSelectedIds((prev) => (prev.includes(eventId) ? prev.filter((id) => id !== eventId) : prev.concat(eventId)));
        };

        return h(
          'div',
          { style: { padding: 16, display: 'flex', flexDirection: 'column', gap: 'var(--mem-5)' } },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--mem-5)' } },
            h(
              'div',
              null,
              h('div', { style: { fontSize: 'var(--mem-fs-title)', fontWeight: 600 } }, '海马体记忆'),
              h('div', { style: { ...labelStyle, marginTop: 2 } }, `${generations.logGen || '—'} · ${generations.indexGen || '—'}`),
            ),
            h(PhaseBadge, { phase: payload.phase }),
          ),
          // UI_TASK_2: the global selector lives in the panel header. Every card
          // below is rendered from the payload of THIS space (backend ?space=).
          h(SpaceSelector, {
            value: activeSpace,
            spaces: spaceIds,
            // Handshake payload: the selector checks capabilities.spaces BEFORE any
            // POST, so a new client on an old host degrades instead of 404-ing.
            payload,
            onChange: (id) => {
              setTransferOpen(false);
              setSelectedIds([]);
              setActiveSpace(id);
            },
            onCreate: (ids) => setSpaceList(ids),
          }),
          // v1.9.0: the layered view. Renders only when the host advertises
          // `capabilities.layers` — an old host (or one without the orchestrator)
          // keeps exactly the single-directory UI it had before.
          payload?.capabilities?.layers === true
            ? h(
                'div',
                { style: { ...cardStyle, display: 'flex', flexDirection: 'column', gap: 'var(--mem-3)' } },
                h(
                  'div',
                  { style: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 'var(--mem-4)' } },
                  h('div', { style: { fontSize: 'var(--mem-fs-body)', fontWeight: 600 } }, '分层（会话 → 项目 → 全局）'),
                  h('div', { style: bodyMutedStyle }, '只读：归属由编排器决定，本面板只显示目录'),
                ),
                h(LayerStrip, { ...layerState, sessionId: session?.sessionId ?? null }),
              )
            : null,
          // Status bar: physical session line + selected space chip.
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 'var(--mem-5)', flexWrap: 'wrap' } },
            h(
              'div',
              {
                style: {
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                  fontSize: 'var(--mem-fs-sm)',
                  color: palette.muted,
                  background: 'rgba(127,127,127,0.08)',
                  border: `1px solid ${palette.border}`,
                  borderRadius: 'var(--mem-r-md)',
                  padding: '4px 10px',
                  fontVariantNumeric: 'tabular-nums',
                },
              },
              statusBarText(session),
            ),
            // v1.9.4: the one-line status, same numbers as /memory status.
            h(
              'div',
              {
                style: {
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                  fontSize: 'var(--mem-fs-sm)',
                  color: session && session.handoffDegraded ? palette.warn : palette.muted,
                  background: 'rgba(127,127,127,0.08)',
                  border: `1px solid ${palette.border}`,
                  borderRadius: 'var(--mem-r-md)',
                  padding: '4px 10px',
                  fontVariantNumeric: 'tabular-nums',
                },
                title: session && session.handoffDegraded
                  ? `交接摘要生成失败：${session.handoffErrorCode || 'MEM_E_HANDOFF_FAILED'}（已降级运行）`
                  : '上下文占用 / 交接阈值 / 交接状态',
              },
              minimalContextLine(session),
            ),
            // v1.5.6: when multi-space is not a live capability the whole space UI
            // silently disappears — the chip would still imply a selector exists.
            payload?.capabilities?.spaces === true
              ? h(
                  'span',
                  {
                    style: {
                      fontSize: 'var(--mem-fs-caption)',
                      color: palette.muted,
                      border: `1px dashed ${palette.border}`,
                      borderRadius: 'var(--mem-r-pill)',
                      padding: '2px 9px',
                      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                    },
                    title: '当前空间（spaces.current）',
                  },
                  `${spaceLabel(currentSpace)} · ${currentSpace}`,
                )
              : null,
            // v1.5.4: a degraded handoff is surfaced, never a silent lock.
            session && session.handoffDegraded
              ? h(
                  'span',
                  { style: { fontSize: 'var(--mem-fs-caption)', color: palette.warn } },
                  `交接已降级：${session.handoffErrorCode || 'MEM_E_HANDOFF_FAILED'}（状态机已放行新会话；可在设置页使用逃生舱重置）`,
                )
              : null,
          ),
          h(
            'div',
            { style: { display: 'flex', gap: 'var(--mem-4)', marginBottom: 8 } },
            ...[
              { id: 'overview', label: '总览' },
              { id: 'graph', label: '图谱' },
              { id: 'memories', label: '记忆' },
              { id: 'conflicts', label: '复核' },
            ].map((tab) =>
              h(
                'button',
                {
                  key: tab.id,
                  type: 'button',
                  onClick: () => setPanelTab(tab.id),
                  style: {
                    ...smallButtonStyle,
                    ...(panelTab === tab.id ? { borderColor: palette.accent, color: palette.accent } : {}),
                  },
                },
                tab.label,
              ),
            ),
          ),
          h('div', { 'data-panel-tab': 'overview', style: { display: panelTab === 'overview' ? 'block' : 'none' } },
          h(WorkModeCard, { sessionId: payload?.panel?.session?.sessionId ?? null }),
          h(SessionIngestCard, { sessionId: payload?.panel?.session?.sessionId ?? null }),
          h(
            'div',
            { style: { display: 'flex', gap: 'var(--mem-5)', flexWrap: 'wrap', alignItems: 'flex-start' } },
            h(StorageRing, {
              used: storage.diskBytes || 0,
              budget: (payload.config && payload.config.storageBudgetMb ? payload.config.storageBudgetMb : DEFAULT_BUDGET_MB) * 1024 * 1024,
            }),
            h(
              'div',
              // v1.10.31: this element is the flex ITEM of the ring+stats row, so it keeps a
              // basis; the columns come from the grid (inline fallback included so the layout
              // survives a host that blocks the injected <style>).
              {
                className: 'mem-statgrid',
                style: {
                  display: 'grid',
                  gap: 'var(--mem-4)',
                  gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
                  flex: '1 1 320px',
                  minWidth: 0,
                },
              },
              h(StatCard, { label: '总记忆数', value: fmtNumber(global.events), hint: '当前空间日志内事件' }),
              h(StatCard, { label: '活跃标签', value: fmtNumber(global.activeTags), hint: '当前空间常驻集合' }),
              h(StatCard, { label: '累计节省 Token', value: fmtNumber(tokens.cumulativeSavedTokens), hint: `${fmtNumber(tokens.evictedBlocks)} 块已驱逐` }),
              h(StatCard, { label: '图谱', value: `${fmtNumber(graphInfo.nodeCount)} / ${fmtNumber(graphInfo.edgeCount)}`, hint: `上限 ${fmtNumber(graphInfo.limit)} 边` }),
              ...(statDetails
                ? [
                    h(StatCard, {
                      label: '标签树',
                      value: `${fmtNumber(tagTreeInfo.nodeCount)} 节点`,
                      hint: `幽灵 ${fmtNumber(tagTreeInfo.ghostCount)} · 待修剪 ${fmtNumber(tagTreeInfo.pendingQueue)}` +
                        // v1.10.43: make silent postings truncation visible on the card itself.
                        (global?.indexTruncated?.dropped > 0
                          ? ` · 索引截断：${fmtNumber(global.indexTruncated.dropped)} 条指针未入倒排（上限 ${fmtNumber(global.indexTruncated.cap)}/标签）`
                          : ''),
                    }),
                    h(StatCard, {
                      label: 'raw 索引覆盖',
                      value:
                        rawInfo.shards > 0
                          ? `${fmtNumber(rawInfo.indexedShards || 0)} / ${fmtNumber(rawInfo.shards)}`
                          : '—',
                      hint:
                        rawInfo.compressionRatio !== null && rawInfo.compressionRatio !== undefined
                          ? `归档压缩率 ${Math.round(rawInfo.compressionRatio * 100)}%`
                          : '稀疏行索引（.idx.json）',
                    }),
                    h(StatCard, {
                      label: 'raw 冷归档',
                      value: rawInfo.archiveCount === undefined ? '—' : `${fmtNumber(rawInfo.archiveCount)} 个月`,
                      hint:
                        rawInfo.archiveCount === undefined
                          ? '旧宿主未上报'
                          : `gzip ${fmtNumber(rawInfo.engines?.gzip || 0)} · zstd ${fmtNumber(rawInfo.engines?.zstd || 0)}` +
                            (rawInfo.savedBytes ? ` · 省 ${fmtBytes(rawInfo.savedBytes)}` : ''),
                    }),
                  ]
                : []),
            ),
          ),
          // v1.11.12 (P8.3): the toggle is the only way in/out of the diagnostic cards.
          h(
            'div',
            { style: { marginTop: 6 } },
            h(
              'button',
              {
                type: 'button',
                style: smallButtonStyle,
                onClick: () => setStatDetails((value) => !value),
              },
              statDetails ? '收起详情（只留 4 张关键卡）' : '显示详情（标签树 / raw 覆盖 / 冷归档）',
            ),
          ),
          Array.isArray(rawInfo.archiveMonths) && rawInfo.archiveMonths.length > 0
            ? h(
                'div',
                { style: { marginTop: 10 } },
                h(
                  'button',
                  {
                    type: 'button',
                    style: smallButtonStyle,
                    onClick: () => setArchiveOpen((open) => !open),
                  },
                  `${archiveOpen ? '收起' : '查看'}归档月度明细（${rawInfo.archiveMonths.length}）`,
                ),
                archiveOpen
                  ? h(
                      'div',
                      { style: { marginTop: 8, overflowX: 'auto' } },
                      h(
                        'table',
                        { style: { width: '100%', borderCollapse: 'collapse', fontSize: 'var(--mem-fs-sm)' } },
                        h(
                          'thead',
                          null,
                          h(
                            'tr',
                            null,
                            ['月份', '引擎', '归档大小', '归档时间'].map((label) =>
                              h(
                                'th',
                                {
                                  key: label,
                                  style: { textAlign: 'left', padding: '4px 8px', color: palette.muted, fontWeight: 600, borderBottom: `1px solid ${palette.border}` },
                                },
                                label,
                              ),
                            ),
                          ),
                        ),
                        h(
                          'tbody',
                          null,
                          [...rawInfo.archiveMonths]
                            .sort((left, right) => String(right.month).localeCompare(String(left.month)))
                            .map((entry) =>
                              h(
                                'tr',
                                { key: entry.name },
                                h('td', { style: { padding: '4px 8px' } }, entry.month || '—'),
                                h('td', { style: { padding: '4px 8px' } }, entry.engine === 'zstd' ? 'zstd' : entry.engine === 'brotli' ? 'brotli' : 'gzip'),
                                h('td', { style: { padding: '4px 8px' } }, fmtBytes(entry.bytes || 0)),
                                h('td', { style: { padding: '4px 8px', color: palette.muted } }, fmtTime(entry.at)),
                              ),
                            ),
                        ),
                      ),
                    )
                  : null,
              )
            : null,
          ),
          h('div', { 'data-panel-tab': 'graph', style: { display: panelTab === 'graph' ? 'block' : 'none' } },
          // Tag search above the graph: native Enter commits the query, and the
          // graph below receives the filtered projection (filterGraphByQuery).
          h(TagSearch, {
            value: searchInput,
            onChange: (value) => setSearchInput(value),
            onSubmit: (value) => setSearchQuery(String(value ?? '').trim()),
          }),
          searchQuery
            ? h('div', { style: bodyMutedStyle }, `检索：${searchQuery}（命中 ${shownGraph.nodes.length} 个标签）`)
            : null,
          graphState.graph
            ? h(KnowledgeGraph, {
                graph: shownGraph,
                config: payload.config || null,
                spaceId: activeSpace || null,
                ghosts: (graphState.tagTree && graphState.tagTree.ghosts) || [],
              })
            : h(
                'div',
                {
                  // v1.10.35 (UI 阶段 4): loading is a status, failure is an alert — a
                  // screen reader should hear the difference, not just see a colour.
                  role: graphState.error ? 'alert' : 'status',
                  'aria-live': graphState.error ? 'assertive' : 'polite',
                  style: { ...cardStyle, color: palette.muted, fontSize: 'var(--mem-fs-body)' },
                },
                graphState.error ? `图谱不可用：${graphState.error.code}` : '正在读取图谱缓存…',
              ),
          ),
          h('div', { 'data-panel-tab': 'memories', style: { display: panelTab === 'memories' ? 'block' : 'none' } },
          // UI_TASK_1/3: business rows are CHECKBOXES for the regulated mover. The
          // old per-row transfer button and the raw event_ids text box are gone.
          h(
            'div',
            { style: cardStyle },
            h('div', { style: { fontSize: 'var(--mem-fs-body)', fontWeight: 600, marginBottom: 4 } }, `记忆详情 · 当前空间（${spaceLabel(currentSpace)}）`),
            h(
              'div',
              { style: { ...bodyMutedStyle, marginBottom: 6 } },
              '勾选记忆后点「移动到…」：先确认目标空间，再做二次显式授权（requireExplicitConsentForTransfer）；AI 自行调用会被引擎拦截（MEM_E_REQUIRE_USER_CONSENT）。',
            ),
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 'var(--mem-5)', marginBottom: 6, flexWrap: 'wrap' } },
              h('button', { type: 'button', style: smallBtn, onClick: () => { setTrustOpen((v) => !v); setTrustMsg(''); } }, trustOpen ? '收起来源与纠错' : '显示来源与纠错（高级）'),
              trustMsg ? h('span', { style: bodyMutedStyle }, trustMsg) : null,
            ),
            recent.items.length === 0
              ? h(
                  'div',
                  { style: bodyMutedStyle },
                  recent.unsupported
                    ? '当前宿主版本不支持记忆列表（旧版本或未重载插件）。请重启 DSH 后重试。'
                    : recent.error
                      ? '记忆列表暂不可用，请稍后重试或联系架构师'
                      : '当前空间暂无记忆',
                )
              : recent.items.map((item) =>
                  h(
                    'label',
                    {
                      key: item.eventId,
                      style: { display: 'flex', alignItems: 'center', gap: 'var(--mem-5)', padding: '6px 0', borderTop: `1px solid ${palette.border}`, cursor: 'pointer' },
                    },
                    h('input', {
                      type: 'checkbox',
                      checked: selectedIds.includes(item.eventId),
                      onChange: () => toggleSelected(item.eventId),
                    }),
                    h(
                      'div',
                      { style: { flex: '1 1 auto', minWidth: 0 } },
                      h('div', { style: { fontSize: 'var(--mem-fs-sm)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.snippet),
                      h(
                        'div',
                        { style: { ...labelStyle, marginBottom: 0, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' } },
                        `${String(item.eventId).slice(0, 12)}… · ${item.day || '—'} · ${(item.tags || []).join(', ') || '无标签'}`,
                      ),
                      trustOpen
                        ? h(
                            'div',
                            { style: { ...labelStyle, marginBottom: 0, display: 'flex', alignItems: 'center', gap: 'var(--mem-3)', flexWrap: 'wrap' } },
                            h('span', null, `来源：${trustProvenanceLabel(item.trust && item.trust.provenance)}${item.trust && item.trust.verified ? ' · 已验证' : ''}${item.trust && item.trust.status === 'quarantined' ? ' · 已标错（不参与召回）' : item.trust && item.trust.status === 'superseded' ? ' · 已被纠正' : item.trust && item.trust.needsRecheck ? ' · 待复核' : ''}`),
                            item.trust && item.trust.status === 'quarantined'
                              ? h('button', { type: 'button', style: smallBtn, disabled: trustBusy === item.eventId, onClick: (event) => { event.preventDefault(); event.stopPropagation(); changeTrust(item.eventId, 'restore'); } }, '恢复')
                              : h('button', { type: 'button', style: smallBtn, disabled: trustBusy === item.eventId, onClick: (event) => { event.preventDefault(); event.stopPropagation(); changeTrust(item.eventId, 'quarantine'); } }, '记错了'),
                          )
                        : null,
                    ),
                  ),
                ),
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 'var(--mem-5)', marginTop: 8 } },
              h('span', { style: bodyMutedStyle }, `已勾选 ${selectedIds.length} 条`),
              h(
                'button',
                {
                  type: 'button',
                  style: smallBtn,
                  disabled: selectedIds.length === 0,
                  onClick: () => setTransferOpen(true),
                  title: '进入跨空间迁移流程（需要二次显式确认）',
                },
                '移动到…',
              ),
              selectedIds.length > 0
                ? h('button', { type: 'button', style: smallBtn, onClick: () => setSelectedIds([]) }, '清空选择')
                : null,
            ),
            transferOpen
              ? h(CrossSpaceTransferUI, {
                  eventIds: selectedIds,
                  sourceSpace: currentSpace,
                  spaces: spaceIds,
                  onClose: () => setTransferOpen(false),
                  onDone: (body, meta) => {
                    // The moved ids left this space (move) or were copied; refresh the
                    // selected space's list and clear the selection either way.
                    setSelectedIds([]);
                    // Soft follow (context.autoSpaceFollow) is the only automatic
                    // space switch, and it is operator-opt-in: a human just moved
                    // data to the target, so following it is a convenience, not AI
                    // initiative. The consent gate still ran before this point.
                    const autoFollow = payload.config && payload.config.context && payload.config.context.autoSpaceFollow === true;
                    if (autoFollow && meta && meta.target) {
                      setActiveSpace(meta.target);
                      setTransferOpen(false);
                    } else {
                      announce('space-changed');
                    }
                  },
                })
              : null,
          ),
          ),
          h(
            'div',
            { 'data-panel-tab': 'conflicts', style: { display: panelTab === 'conflicts' ? 'block' : 'none' } },
            h(ConflictReviewPanel),
          ),
          h(
            'div',
            { style: cardStyle },
            h('div', { style: { fontSize: 'var(--mem-fs-body)', fontWeight: 600, marginBottom: 6 } }, '维护'),
            h(Row, { label: '上次成功', value: fmtTime(maintenance.lastSuccessAt) }),
            h(Row, { label: '下次预计', value: fmtTime(maintenance.nextRunAt) }),
            h(Row, { label: 'Cron', value: maintenance.maintenanceCron || '—' }),
            h(Row, { label: '图谱生成于', value: fmtTime(graphInfo.generatedAt) }),
            h(Row, { label: '标签树生成于', value: fmtTime(tagTreeInfo.generatedAt) }),
          ),
          h('div', { style: { ...labelStyle, marginTop: 2 } }, '数据每 3 秒自动刷新；空间切换在顶部空间选择器；配置请到 设置 → 海马体记忆。'),
        );
      }

      // ---- settings ----------------------------------------------------------

      /** v1.10.44: pull the config key out of a label like 「阈值（context.x）」. */
      function settingKeyFromLabel(label) {
        const match = String(label ?? '').match(/[（(]([A-Za-z][A-Za-z0-9_.]*)[）)]/);
        return match ? match[1] : null;
      }

      function Toggle(props) {
        return h(
          'label',
          { style: { display: 'flex', alignItems: 'flex-start', gap: 'var(--mem-5)', padding: '8px 0', cursor: props.disabled ? 'default' : 'pointer' }, 'data-setting-key': settingKeyFromLabel(props.label) || undefined },
          h('input', {
            type: 'checkbox',
            checked: Boolean(props.checked),
            disabled: Boolean(props.disabled),
            onChange: (event) => props.onChange(event.target.checked),
            style: { marginTop: 2 },
          }),
          h('span', null, h('span', { style: { fontSize: 'var(--mem-fs-body)' } }, props.label), props.hint ? h('div', { style: bodyMutedStyle }, props.hint) : null),
        );
      }

      function Field(props) {
        return h(
          'label',
          { style: { display: 'block', padding: '8px 0' }, 'data-setting-key': settingKeyFromLabel(props.label) || undefined },
          h('div', { style: { fontSize: 'var(--mem-fs-body)', marginBottom: 4 } }, props.label),
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 'var(--mem-4)' } },
            h('input', {
              type: 'number',
              value: props.value,
              min: props.min,
              max: props.max,
              step: props.step,
              disabled: Boolean(props.disabled),
              onChange: (event) => props.onChange(Number(event.target.value)),
              style: { width: 140, padding: '6px 8px', borderRadius: 'var(--mem-r-md)', border: `1px solid ${palette.border}`, background: 'transparent', color: palette.text },
            }),
            props.suffix ? h('span', { style: bodyMutedStyle }, props.suffix) : null,
          ),
          props.hint ? h('div', { style: { ...bodyMutedStyle, marginTop: 4 } }, props.hint) : null,
        );
      }

      function Select(props) {
        return h(
          'label',
          { style: { display: 'block', padding: '8px 0' }, 'data-setting-key': settingKeyFromLabel(props.label) || undefined },
          h('div', { style: { fontSize: 'var(--mem-fs-body)', marginBottom: 4 } }, props.label),
          h(
            'select',
            {
              value: props.value,
              disabled: Boolean(props.disabled),
              onChange: (event) => props.onChange(event.target.value),
              style: { width: 220, padding: '6px 8px', borderRadius: 'var(--mem-r-md)', border: `1px solid ${palette.border}`, background: 'transparent', color: palette.text },
            },
            (props.options || []).map((option) => h('option', { key: option.value, value: option.value }, option.label)),
          ),
          props.hint ? h('div', { style: { ...bodyMutedStyle, marginTop: 4 } }, props.hint) : null,
        );
      }

      function TextInput(props) {
        return h(
          'label',
          { style: { display: 'block', padding: '8px 0' }, 'data-setting-key': settingKeyFromLabel(props.label) || undefined },
          h('div', { style: { fontSize: 'var(--mem-fs-body)', marginBottom: 4 } }, props.label),
          h('input', {
            type: 'text',
            value: props.value,
            disabled: Boolean(props.disabled),
            onChange: (event) => props.onChange(event.target.value),
            style: { width: 220, padding: '6px 8px', borderRadius: 'var(--mem-r-md)', border: `1px solid ${palette.border}`, background: 'transparent', color: palette.text },
          }),
          props.hint ? h('div', { style: { ...bodyMutedStyle, marginTop: 4 } }, props.hint) : null,
        );
      }

      /**
       * Slider + numeric box for the L1.5 lifetime knobs. The label carries a
       * `title` tooltip (hover) with the scenario hint, and the hint is also
       * rendered below so it is readable on touch devices.
       */
      function Slider(props) {
        const value = Number(props.value);
        const boxStyle = {
          width: 88,
          marginLeft: 10,
          padding: '4px 6px',
          borderRadius: 'var(--mem-r-md)',
          border: `1px solid ${palette.border}`,
          background: 'transparent',
          color: palette.text,
        };
        return h(
          'label',
          { style: { display: 'block', padding: '8px 0' }, title: props.hint || '', 'data-setting-key': settingKeyFromLabel(props.label) || undefined },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 'var(--mem-4)', marginBottom: 4 } },
            h('span', { style: { fontSize: 'var(--mem-fs-body)' } }, props.label),
            h('span', { style: { ...labelStyle, marginBottom: 0, fontVariantNumeric: 'tabular-nums' } }, `${value}${props.suffix || ''}`),
          ),
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center' } },
            h('input', {
              type: 'range',
              value,
              min: props.min,
              max: props.max,
              step: props.step,
              disabled: Boolean(props.disabled),
              onChange: (event) => props.onChange(Number(event.target.value)),
              style: { flex: '1 1 180px', maxWidth: 260, accentColor: palette.accent },
            }),
            h('input', {
              type: 'number',
              value,
              min: props.min,
              max: props.max,
              step: props.step,
              disabled: Boolean(props.disabled),
              onChange: (event) => props.onChange(Number(event.target.value)),
              style: boxStyle,
            }),
          ),
          props.hint ? h('div', { style: { ...bodyMutedStyle, marginTop: 4 } }, props.hint) : null,
        );
      }

      function Section(props) {
        // v1.6.3 简洁模式：`hidden` 的卡片整块不渲染（不卸载数据、不写回默认值）。
        if (props.hidden === true) return null;
        return h(
          'div',
          { style: cardStyle },
          h('div', { style: { fontSize: 'var(--mem-fs-body)', fontWeight: 600, marginBottom: 4 } }, props.title),
          props.hint ? h('div', { style: { ...bodyMutedStyle, marginBottom: 6 } }, props.hint) : null,
          props.children,
        );
      }

      /**
       * v1.6.3 — 设置页有两种视图：专业模式（全部卡片）与简洁模式（四块）。
       *
       * 简洁模式是**纯显示层**：隐藏的卡片既不渲染也不参与保存，POST 只携带可见键，
       * 因此文件里未显示的配置保持原值（新装即默认值，专业模式调过的不会被覆盖）。
       * 选择只存在浏览器 localStorage，不进插件配置，也不影响引擎行为。
       */
      const SETTINGS_MODE_KEY = 'hippocampus:settings-mode';
      /** 简洁模式下提交的键：只覆盖四块可见卡片里的设置。 */
      const SIMPLE_PATCH_KEYS = [
        'identity.eventTimePolicy',
        'context.maxTokens',
        'context.maxInjectTokens',
        'context.threshold',
        'context.target',
        'context.injectPrompt',
        // v1.6.7 M1: visible in the 上下文窗口 card in both modes, so it must also be
        // in the simple-mode allowlist — a control that renders but never saves is a lie.
        'context.injectMode',
        'raw.mode',
        'raw.maxTotalMb',
        'raw.compressionEngine',
        // v1.15.0: simple mode exposes the "一次最多回忆几条" preset.
        'retrieval.topK',
        // v1.15.0: the "空闲时自动整理记忆" toggle edits enableDream; without this the
        // diff patch was silently filtered out and the switch only looked like a UI.
        'enableDream',
      ];
      /** 简洁模式仍要做范围校验的数字项（与 SIMPLE_PATCH_KEYS 对齐）。 */
      const SIMPLE_NUMBER_KEYS = ['context.maxTokens', 'context.maxInjectTokens', 'context.threshold', 'context.target', 'rawMaxTotalMb'];

      function readSettingsMode() {
        try {
          // v1.15.0: first-time users land in the plain-language view; choosing 专业模式 stores 'pro'.
          return window.localStorage.getItem(SETTINGS_MODE_KEY) === 'pro' ? 'pro' : 'simple';
        } catch (ignored) {
          // Private mode / 禁用的 storage：退回专业模式，不抛错。
          return 'pro';
        }
      }

      function writeSettingsMode(mode) {
        try {
          window.localStorage.setItem(SETTINGS_MODE_KEY, mode === 'simple' ? 'simple' : 'pro');
        } catch (ignored) {
          // 写不进去就只在本次会话生效；显隐是纯客户端偏好，不值得阻断。
        }
      }

      const EVENT_TIME_OPTIONS = [
        { value: 'content', label: 'content — 由内容推导（默认）' },
        { value: 'explicit', label: 'explicit — 调用方必须给时间' },
        { value: 'ingest', label: 'ingest — 用写入时刻' },
      ];

      /** v1.9.13: who may fold this context surface (mirrors the resolver's enum). */
      const OWNERSHIP_OPTIONS = [
        { value: 'auto', label: 'auto — 有人折叠就让出，交接保留（默认）' },
        { value: 'lone', label: 'lone — 始终由海马体折叠' },
        { value: 'shared', label: 'shared — 只观察，不折叠也不交接' },
      ];

      /** Server config -> form draft (nested groups kept separate). */
      /**
       * v1.10.37（设置页 P0）——叶级差异计数，用来回答“有几项还没保存”。
       * 只比较叶子：对象逐键递归，数组按引用/内容字符串比较（当前 draft 里数组只有
       * tools.disabled，保存前后都是新数组，因此对它做 JSON 比较）。
       */
      function countDraftChanges(a, b) {
        if (a === b) return 0;
        if (Array.isArray(a) || Array.isArray(b)) return JSON.stringify(a) === JSON.stringify(b) ? 0 : 1;
        if (a && b && typeof a === 'object' && typeof b === 'object') {
          const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
          let count = 0;
          for (const key of keys) count += countDraftChanges(a[key], b[key]);
          return count;
        }
        return 1;
      }

      /** 设置项搜索：一个控件是否命中（label / hint / title / 当前值）。 */
      function settingMatches(element, query) {
        if (!query) return true;
        const props = (element && element.props) || {};
        const hay = [props.label, props.hint, props.title, props.value]
          .filter((value) => typeof value === 'string')
          .join(' ')
          .toLowerCase();
        return hay.includes(query);
      }

      /**
       * v1.10.38（设置页 P1）——跨字段阈值顺序校验。
       *
       * 四条线的关系由引擎决定（index.js 的 foldGate / pruneAllowed / 交接守卫）：
       *   一次折叠点 onceFoldAt ≤ 折叠阈值 threshold < 硬停 hardStopRatio；
       *   交接阈值 autoRolloverThreshold 不应早于折叠阈值（否则还没折就交接）。
       * 违反“threshold < hardStop”是**错误**（那个阈值永远够不到）；
       * 其余是警告，不拦保存。
       */
      /**
       * v1.11.16 (P8.2 third slice): keep only the entries whose value changed since the
       * last saved draft. JSON equality is enough for the scalars / short arrays this form
       * produces, and it makes "save re-asserted an untouched field" impossible.
       */
      function diffPatch(desired, base) {
        const out = {};
        for (const [key, value] of Object.entries(desired || {})) {
          const before = base ? base[key] : undefined;
          if (JSON.stringify(before) !== JSON.stringify(value)) out[key] = value;
        }
        return out;
      }

      /**
       * v1.11.15 (P8.2 second slice): the schema is the authority on what may be saved.
       * A rendered key the host does not accept is drift; catch it BEFORE the POST so the
       * message names the key instead of surfacing a server-side 400.
       */
      function unknownPatchKeys(patch, schema) {
        if (!Array.isArray(schema) || schema.length === 0) return [];
        const known = new Set(schema.map((entry) => (entry && entry.path) || null).filter(Boolean));
        return Object.keys(patch || {}).filter((key) => !known.has(key));
      }

      /**
       * v1.11.17 (P8.2 final slice, pilot): schema-driven numeric controls.
       *
       * The host schema decides WHICH keys exist and their type; this table only carries
       * UI metadata (label/hint/range/step) — one table instead of min/max scattered in
       * JSX. A key the host does not publish is silently skipped (schema is the authority);
       * a key without UI metadata is skipped too, instead of rendering a guessed control.
       */
      const SCHEMA_NUMBER_UI = Object.freeze({
        'context.threshold': {
          label: '淘汰阈值（context.threshold）',
          hint: '占用超过该比例即开始淘汰，必须大于收敛目标。',
          min: 0.1,
          max: 0.99,
          step: 0.01,
          draft: 'context.threshold',
        },
        'context.smartPrune.onceFoldAt': {
          label: '一次性折叠触发比例（context.smartPrune.onceFoldAt）',
          hint: '占用到这个比例折叠一次并立即交接；0 = 关闭一次性折叠。',
          min: 0,
          max: 0.85,
          step: 0.01,
          draft: 'context.smartPruneOnceFoldAt',
        },
        'context.smartPrune.threshold': {
          label: '折叠阈值（context.smartPrune.threshold）',
          hint: '投影占用达到它才允许折叠；必须低于硬停线，否则永远不会触发折叠。',
          min: 0.01,
          max: 0.99,
          step: 0.01,
          draft: 'context.smartPruneThreshold',
        },
        'context.smartPrune.hardStopRatio': {
          label: '折叠硬停线（context.smartPrune.hardStopRatio）',
          hint: '达到它就禁止折叠并强制交接。必须高于折叠阈值。',
          min: 0.5,
          max: 0.99,
          step: 0.01,
          draft: 'context.smartPruneHardStop',
        },
        'context.autoRolloverThreshold': {
          label: '交接触发比例（context.autoRolloverThreshold）',
          hint: '占原生窗口的比例，达到后触发自动交接；不要早于折叠阈值。',
          min: 0.5,
          max: 0.99,
          step: 0.01,
          draft: 'context.autoRolloverThreshold',
        },
        // v1.11.18 (P8.2 逐组迁移 · retention): the four L1.5 knobs move to the schema table.
        'tagTree.midHalfLifeMultiplier': {
          label: 'mid 半衰期倍率（tagTree.midHalfLifeMultiplier）',
          hint: 'mid 半衰期 = 倍率 × leaf 半衰期（1 天）。默认 3：mid 比叶子多活 3 倍。',
          min: 1,
          max: 10,
          step: 0.5,
          draft: 'tagTree.midHalfLifeMultiplier',
        },
        'tagTree.midGracePeriodDays': {
          label: 'mid 宽限期（tagTree.midGracePeriodDays）',
          hint: 'mid 失去最后一个叶子后的宽限天数（默认 30）。期内只返回幽灵元数据，不注入正文。',
          min: 7,
          max: 180,
          step: 1,
          suffix: '天',
          draft: 'tagTree.midGracePeriodDays',
        },
        'tagTree.pruneBatchSize': {
          label: '剪枝批大小（tagTree.pruneBatchSize）',
          hint: '每次维护最多消费的待修剪叶子数（默认 100）；调小避免一次维护风暴。',
          min: 10,
          max: 500,
          step: 10,
          draft: 'tagTree.pruneBatchSize',
        },
        'tagTree.leafDecayFloor': {
          label: 'leaf 衰减地板（tagTree.leafDecayFloor）',
          hint: '0 = 只按引用归零死亡；>0 时衰减低于该分数又被排队的叶子会被修剪。',
          min: 0,
          max: 1,
          step: 0.01,
          draft: 'tagTree.leafDecayFloor',
        },
        // v1.11.19 (P8.2 逐组迁移 · L2.5 隔离层)
        'temp.ttlDays': {
          label: '隔离期（temp.ttlDays）',
          hint: '观察窗口：到期时“最后窗口内被强化且 hitCount≥2”才晋升 L3，否则物理删除。',
          min: 1,
          max: 3650,
          step: 1,
          suffix: '天',
          draft: 'temp.ttlDays',
        },
        'temp.promotionWindowDays': {
          label: '晋升窗口（temp.promotionWindowDays）',
          hint: '必须不大于隔离期；只统计窗口内的强化。',
          min: 0,
          max: 3650,
          step: 1,
          suffix: '天',
          draft: 'temp.promotionWindowDays',
        },
        // v1.11.20 (P8.2 逐组迁移 · ingest): Dream / L2 合并的 numeric knobs.
        'dream.minGroupSize': { label: '成组最少条数（dream.minGroupSize）', hint: '同标签至少这么多条才进入蒸馏候选。', min: 2, max: 50, step: 1, draft: 'dream.minGroupSize' },
        'dream.maxGroupsPerRun': { label: '单次最多蒸馏组数（dream.maxGroupsPerRun）', hint: '一次维护最多蒸馏多少组，控制成本。', min: 1, max: 50, step: 1, draft: 'dream.maxGroupsPerRun' },
        'dream.maxSummaryChars': { label: '摘要字数上限（dream.maxSummaryChars）', hint: '超过就被拒绝（不会截断成半句话）。', min: 40, max: 2000, step: 20, draft: 'dream.maxSummaryChars' },
        'dream.maxSourceChars': { label: '单条来源字数上限（dream.maxSourceChars）', hint: '每条来源进入提示的最大字符数。', min: 80, max: 4000, step: 40, draft: 'dream.maxSourceChars' },
        'dream.maxEventsPerGroup': { label: '每组最多来源条数（dream.maxEventsPerGroup）', hint: '每组提示里最多放多少条来源事件。', min: 2, max: 50, step: 1, draft: 'dream.maxEventsPerGroup' },
        'dream.llmTimeoutMs': { label: 'LLM 超时（毫秒，dream.llmTimeoutMs）', hint: '单次蒸馏调用的超时；超时算一次失败。', min: 500, max: 120000, step: 500, draft: 'dream.llmTimeoutMs' },
        'dream.failureThreshold': { label: '熔断阈值（dream.failureThreshold）', hint: '连续失败达到该次数即熔断 LLM，冷却期内只本地降级。', min: 1, max: 20, step: 1, draft: 'dream.failureThreshold' },
        'dream.cooldownMinutes': { label: '熔断冷却（分钟，dream.cooldownMinutes）', hint: '熔断后多久再尝试 LLM。', min: 1, max: 1440, step: 1, draft: 'dream.cooldownMinutes' },
        'dream.compensateAfterHours': { label: '会话开始时补偿阈值（小时，dream.compensateAfterHours）', hint: '超过该时长没有 Dream 时，会话开始补跑一次。', min: 1, max: 720, step: 1, draft: 'dream.compensateAfterHours' },
        'l2Merge.minGroupSize': { label: '成组最少条数（l2Merge.minGroupSize）', hint: '同标签至少这么多条才合并。', min: 2, max: 20, step: 1, draft: 'l2Merge.minGroupSize' },
        'l2Merge.maxGroupsPerRun': { label: '单次最多合并组数（l2Merge.maxGroupsPerRun）', hint: '一次维护最多合并多少组。', min: 1, max: 50, step: 1, draft: 'l2Merge.maxGroupsPerRun' },
        'l2Merge.maxSummaryChars': { label: '合并文本字数上限（l2Merge.maxSummaryChars）', hint: '合并后文本的最大字符数。', min: 100, max: 2000, step: 20, draft: 'l2Merge.maxSummaryChars' },
        // v1.11.21 (P8.2 收口): graph size + native window.
        'graphMaxNodes': { label: '节点上限（graphMaxNodes）', hint: '默认 80。调大能看见更多标签，但布局更密。', min: 10, max: 2000, step: 10, draft: 'graphMaxNodes' },
        'graphMaxEdges': { label: '边上限（graphMaxEdges）', hint: '保存后立即按新上限重新拉取图谱并重绘。', min: 100, max: 2000, step: 100, draft: 'graphMaxEdges' },
        'context.nativeTokenLimit': { label: '原生窗口（context.nativeTokenLimit）', hint: '低于该 token 数绝不折叠；超过则走 L1.5 分层折叠。', min: 512, max: 1000000, step: 512, draft: 'context.nativeTokenLimit' },

      });

      /** Render slider+numeric controls straight from the host schema + UI table. */
      function SchemaNumberFields({ bag, paths }) {
        const schema = (bag && bag.configSchema) || [];
        const draft = (bag && bag.draft) || {};
        const edit = (bag && bag.edit) || (() => {});
        const disabled = Boolean(bag && bag.disabled);
        const readDraft = (path) => path.split('.').reduce((node, key) => (node === null || node === undefined ? undefined : node[key]), draft);
        // An empty schema means the host is older / the fetch failed: render from the UI
        // table instead of dropping every control (visible beats silently missing).
        const schemaKnown = schema.length > 0;
        return (paths || [])
          .filter((path) => !schemaKnown || schema.some((entry) => entry && entry.path === path && entry.type === 'number'))
          .map((path) => {
            const meta = SCHEMA_NUMBER_UI[path];
            if (!meta) return null;
            return h(Slider, {
              key: path,
              label: meta.label,
              hint: meta.hint,
              value: readDraft(meta.draft),
              min: meta.min,
              max: meta.max,
              step: meta.step,
              suffix: meta.suffix,
              onChange: (value) => edit(meta.draft, value),
              disabled,
            });
          })
          .filter(Boolean);
      }

            const buildPatch = (source) => ({
        maintenanceCron: String(source.maintenanceCron).trim(),
        briefing: Boolean(source.briefing),
        promptSection: Boolean(source.promptSection),
        diaryTool: Boolean(source.diaryTool),
        autoMaintainOnBoot: Boolean(source.autoMaintainOnBoot),
        enableDream: Boolean(source.enableDream),
        enableReflection: Boolean(source.enableReflection),
        dreamIdleMinutes: Number(source.dreamIdleMinutes),
        graphMaxEdges: Number(source.graphMaxEdges),
        graphMaxNodes: Number(source.graphMaxNodes),
        'ui.graphGlowEnabled': Boolean((source.ui || {}).graphGlowEnabled),
        'ui.graphGlowPreset': (source.ui || {}).graphGlowPreset || 'accent',
        'ui.graphGlowCustom': normalizeHex((source.ui || {}).graphGlowCustom),
        'ui.graphCanvasTint': (source.ui || {}).graphCanvasTint || 'auto',
        'ui.graphActivityPersist': Boolean((source.ui || {}).graphActivityPersist),
        storageBudgetMb: Number(source.storageBudgetMb),
        'decay.halfLifeDays': Number(source.decayHalfLifeDays),
        'activeSet.cap': Number(source.activeSetCap),
        maxRecallTopK: Number(source.maxRecallTopK),
        'retrieval.topK': Number(source.retrievalTopK),
        'context.maxTokens': Number(source.context.maxTokens),
        'context.maxInjectTokens': Number(source.context.maxInjectTokens),
        'context.threshold': Number(source.context.threshold),
        'context.target': Number(source.context.target),
        'context.injectPrompt': Boolean(source.context.injectPrompt),
        'context.injectMode': source.context.injectMode === 'full' ? 'full' : 'index',
        'context.hintsIdleSilenceAfter': Number(source.context.hintsIdleSilenceAfter),
        'context.statePointer.enabled': Boolean(source.context.statePointer && source.context.statePointer.enabled),
        'context.autoSpaceFollow': Boolean(source.context.autoSpaceFollow),
        'context.autoRolloverEnabled': Boolean(source.context.autoRolloverEnabled),
        'context.coldStartInjectSummary': Boolean(source.context.coldStartInjectSummary),
        'context.coldStartInjectRecentTurns': Boolean(source.context.coldStartInjectRecentTurns),
        'context.autoRolloverThreshold': Number(source.context.autoRolloverThreshold),
        'context.nativeTokenLimit': Number(source.context.nativeTokenLimit),
        'context.requireExplicitConsentForTransfer': Boolean(source.context.requireExplicitConsentForTransfer),
        // v1.9.13: the operator's switches over the 1.9.8–1.9.11 machinery. Every
        // one of these is in EDITABLE_CONFIG_KEYS and resolved by resolveConfig —
        // the three-way test locks that, so a control can never render and not save.
        'context.ownership':
          source.context.ownership === 'lone' || source.context.ownership === 'shared' ? source.context.ownership : 'auto',
        'context.smartPrune.enabled': Boolean(source.context.smartPruneEnabled),
        'context.smartPrune.onceFoldAt': Number(source.context.smartPruneOnceFoldAt),
        // v1.11.17: these two were loaded into the draft but never saved (no control,
        // no mapping) — the fold-threshold pair was effectively read-only by accident.
        'context.smartPrune.threshold': Number(source.context.smartPruneThreshold),
        'context.smartPrune.hardStopRatio': Number(source.context.smartPruneHardStop),
        'context.liveCompact.enabled': Boolean(source.context.liveCompactEnabled),
        // v1.10.36: the A-batch knobs are now writable from the settings page (and the
        // route list below accepts them).
        'context.compaction.mode': source.context.compactionMode,
        'context.liveCompact.toolResultChars': Number(source.context.liveCompactToolResultChars),
        'context.liveCompact.protectTurns': Number(source.context.liveCompactProtectTurns),
        'context.smartPrune.includeAssistant': Boolean(source.context.smartPruneIncludeAssistant),
        'handoff.mode': source.handoff.mode,
        'handoff.minIntervalMs': Number(source.handoff.minIntervalMs),
        'handoff.requestBudgetMs': Number(source.handoff.requestBudgetMs),
        'handoff.failFastBudgetMs': Number(source.handoff.failFastBudgetMs),
        'index.maxPostingsPerTag': Number(source.index.maxPostingsPerTag),
        'tools.disabled': Array.isArray(source.tools.disabled) ? [...source.tools.disabled] : [],
        'tagging.autoTag': Boolean(source.tagging.autoTag),
        'tagging.maxTags': Number(source.tagging.maxTags),
        // v1.9.0: save the canonical key only. Writing both would be rejected as a
        // disagreement by the resolver (it mirrors them itself).
        'features.layers': Boolean(source.features.layers),
        'features.crossSpaceTransfer': Boolean(source.features.crossSpaceTransfer),
        'features.crossSpaceRecall': Boolean(source.features.crossSpaceRecall),
        'dream.useLlm': Boolean(source.dream.useLlm),
        // v1.9.1: only the transport policy is writable over HTTP; the endpoint
        // and credential keys are deliberately absent from this form.
        'dream.llm.useHost': Boolean(source.dream.llmUseHost),
        'dream.llm.maxTokens': Number(source.dream.llmMaxTokens),
        'dream.minGroupSize': Number(source.dream.minGroupSize),
        'dream.maxGroupsPerRun': Number(source.dream.maxGroupsPerRun),
        'dream.maxSummaryChars': Number(source.dream.maxSummaryChars),
        'dream.maxSourceChars': Number(source.dream.maxSourceChars),
        'dream.maxEventsPerGroup': Number(source.dream.maxEventsPerGroup),
        'dream.llmTimeoutMs': Number(source.dream.llmTimeoutMs),
        'dream.failureThreshold': Number(source.dream.failureThreshold),
        'dream.cooldownMinutes': Number(source.dream.cooldownMinutes),
        'dream.compensateAfterHours': Number(source.dream.compensateAfterHours),
        'dream.onlyLowValley': Boolean(source.dream.onlyLowValley),
        'l2Merge.enabled': Boolean(source.l2Merge.enabled),
        'l2Merge.minGroupSize': Number(source.l2Merge.minGroupSize),
        'l2Merge.maxGroupsPerRun': Number(source.l2Merge.maxGroupsPerRun),
        'l2Merge.maxSummaryChars': Number(source.l2Merge.maxSummaryChars),
        'temp.ttlDays': Number(source.temp.ttlDays),
        'temp.promotionWindowDays': Number(source.temp.promotionWindowDays),
        'raw.mode': String(source.rawMode),
        'raw.minSalience': Number(source.rawMinSalience),
        'raw.maxTotalMb': Number(source.rawMaxTotalMb),
        'raw.retentionDays': Number(source.rawRetentionDays),
        'raw.archiveAfterDays': Number(source.rawArchiveAfterDays),
        'raw.compressionEngine': ['brotli', 'zstd', 'gzip'].includes(source.rawCompressionEngine)
          ? source.rawCompressionEngine
          : 'brotli',
        'raw.maxScanTurns': Number(source.rawMaxScanTurns),
        'delete.graceHours': Number(source.deleteGraceHours),
        'review.enabled': Boolean(source.reviewEnabled),
        'tagTree.midHalfLifeMultiplier': Number(source.tagTree.midHalfLifeMultiplier),
        'tagTree.midGracePeriodDays': Number(source.tagTree.midGracePeriodDays),
        'tagTree.pruneBatchSize': Number(source.tagTree.pruneBatchSize),
        'tagTree.leafDecayFloor': Number(source.tagTree.leafDecayFloor),
        // v1.10.42: hierarchy mode for the L1.5 tree.
        'tagTree.hierarchy': source.tagTree.hierarchy,
        'identity.eventTimePolicy': source.eventTimePolicy,
      });

      function validateFoldOrdering({ onceFoldAt = 0, threshold = 0.85, hardStopRatio = 0.85, autoRolloverThreshold = 0.85 } = {}) {
        const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
        const once = num(onceFoldAt);
        const thr = num(threshold);
        const hard = num(hardStopRatio);
        const roll = num(autoRolloverThreshold);
        const errors = [];
        const warnings = [];
        if (thr !== null && hard !== null && thr >= hard) {
          errors.push(`折叠阈值 ${thr} 必须低于硬停线 ${hard}，否则永远不会触发折叠`);
        }
        if (once !== null && thr !== null && once > thr) {
          warnings.push(`一次性折叠点 ${once} 高于折叠阈值 ${thr}`);
        }
        if (roll !== null && thr !== null && roll < thr) {
          warnings.push(`交接阈值 ${roll} 早于折叠阈值 ${thr}，折叠还没发生就要交接`);
        }
        return {
          ok: errors.length === 0,
          errors,
          warnings,
          order: [
            { key: 'onceFoldAt', value: once },
            { key: 'threshold', value: thr },
            { key: 'hardStopRatio', value: hard },
            { key: 'autoRolloverThreshold', value: roll },
          ],
        };
      }

      function draftFromConfig(config) {        return {
          maintenanceCron: config.maintenanceCron,
          briefing: Boolean(config.briefing),
          promptSection: Boolean(config.promptSection),
          diaryTool: Boolean(config.diaryTool),
          autoMaintainOnBoot: Boolean(config.autoMaintainOnBoot),
          enableDream: Boolean(config.enableDream),
          enableReflection: Boolean(config.enableReflection),
          dreamIdleMinutes: Number(config.dreamIdleMinutes),
          graphMaxEdges: Number(config.graphMaxEdges),
          graphMaxNodes: Number(config.graphMaxNodes),
          // v1.7.4 graph appearance: glow + canvas. Defaults mirror config.js.
          ui: {
            graphGlowEnabled: config.ui ? config.ui.graphGlowEnabled !== false : true,
            graphGlowPreset: (config.ui && config.ui.graphGlowPreset) || 'accent',
            graphGlowCustom: (config.ui && config.ui.graphGlowCustom) || '',
            graphCanvasTint: (config.ui && config.ui.graphCanvasTint) || 'auto',
            graphActivityPersist: Boolean(config.ui && config.ui.graphActivityPersist),
          },
          storageBudgetMb: Number(config.storageBudgetMb),
          // L1.5 tag-tree lifecycle. Defaults mirror config.js; the form sends the
          // four dotted keys back in the same patch as every other setting.
          tagTree: {
            midHalfLifeMultiplier: Number(config.tagTree?.midHalfLifeMultiplier),
            midGracePeriodDays: Number(config.tagTree?.midGracePeriodDays),
            pruneBatchSize: Number(config.tagTree?.pruneBatchSize),
            leafDecayFloor: Number(config.tagTree?.leafDecayFloor),
            // v1.10.42: 'slash'（默认）| 'slash+colon'
            hierarchy: config.tagTree?.hierarchy,
          },
          // Tool schema pruning: suffixes only (no toolPrefix). Core tools are never
          // persisted as disabled; validation rejects them server-side anyway.
          tools: {
            disabled: Array.isArray(config.tools && config.tools.disabled) ? [...config.tools.disabled] : [],
          },
          // Pre-ingest tagging (v1.5.6): model tags win; this only fills in anchors
          // for untagged writes.
          tagging: {
            autoTag: (config.tagging && config.tagging.autoTag) !== false,
            maxTags: Number(config.tagging?.maxTags),
          },
          // v1.5.6 capability flags: off => space tools/routes disappear.
          features: {
            // v1.9.0: `layers` is canonical, `multiSpace` is the alias the resolver
            // keeps mirrored — either one missing means "on" (the default).
            layers: (config.features && config.features.layers !== undefined
              ? config.features.layers
              : config.features && config.features.multiSpace) !== false,
            crossSpaceTransfer: (config.features && config.features.crossSpaceTransfer) !== false,
            crossSpaceRecall: (config.features && config.features.crossSpaceRecall) === true,
          },
          // v1.5.6 offline Dream tunables (safe subset; llm credentials are never
          // sent to the browser).
          dream: {
            useLlm: (config.dream && config.dream.useLlm) !== false,
            minGroupSize: Number(config.dream?.minGroupSize),
            maxGroupsPerRun: Number(config.dream?.maxGroupsPerRun),
            maxSummaryChars: Number(config.dream?.maxSummaryChars),
            maxSourceChars: Number(config.dream?.maxSourceChars),
            maxEventsPerGroup: Number(config.dream?.maxEventsPerGroup),
            llmTimeoutMs: Number(config.dream?.llmTimeoutMs),
            failureThreshold: Number(config.dream?.failureThreshold),
            cooldownMinutes: Number(config.dream?.cooldownMinutes),
            compensateAfterHours: Number(config.dream?.compensateAfterHours),
            onlyLowValley: (config.dream && config.dream.onlyLowValley) !== false,
            // v1.9.1: transport policy (the endpoint/credential below it is never
            // editable here on purpose).
            llmUseHost: !(config.dream && config.dream.llm && config.dream.llm.useHost === false),
            // v1.9.2: the output budget — raise it when the panel reports llm-truncated.
            llmMaxTokens: Number(config.dream?.llm?.maxTokens),
          },
          // v1.5.6 L2 multi-merge tunables (offline maintain phase).
          l2Merge: {
            enabled: (config.l2Merge && config.l2Merge.enabled) !== false,
            minGroupSize: Number(config.l2Merge?.minGroupSize),
            maxGroupsPerRun: Number(config.l2Merge?.maxGroupsPerRun),
            maxSummaryChars: Number(config.l2Merge?.maxSummaryChars),
          },
          decayHalfLifeDays: Number(config.decay?.halfLifeDays),
          activeSetCap: Number(config.activeSet?.cap),
          maxRecallTopK: Number(config.maxRecallTopK),
          retrievalTopK: Number((config.retrieval && config.retrieval.topK) ?? config.retrievalTopK),
          rawMode: (config.raw && config.raw.mode) ?? 'salience',
          rawMinSalience: Number(config.raw?.minSalience),
          rawMaxTotalMb: Number(config.raw?.maxTotalMb),
          rawRetentionDays: Number(config.raw?.retentionDays),
          rawArchiveAfterDays: Number(config.raw?.archiveAfterDays),
          rawCompressionEngine: ['brotli', 'zstd', 'gzip'].includes(config.raw && config.raw.compressionEngine)
            ? config.raw.compressionEngine
            : 'brotli',
          rawMaxScanTurns: Number(config.raw?.maxScanTurns),
          deleteGraceHours: Number(config.delete?.graceHours),
          reviewEnabled: (config.review && config.review.enabled) !== false,
          context: {
            maxTokens: Number(config.context.maxTokens),
            // v1.5.6: the per-recall response ceiling (older hosts omit it).
            maxInjectTokens: Number(config.context?.maxInjectTokens),
            threshold: Number(config.context.threshold),
            target: Number(config.context.target),
            injectPrompt: Boolean(config.context.injectPrompt),
            injectMode: config.context && config.context.injectMode === 'full' ? 'full' : 'index',
            hintsIdleSilenceAfter: Number(config.context?.hintsIdleSilenceAfter),
            statePointer: (config.context && config.context.statePointer) || { enabled: true, maxChars: 300 },
            // v1.5.0 physical routing + session handoff. Read with defaults so an
            // older Host half that has not learned these keys yet still renders.
            autoSpaceFollow: Boolean((config.context && config.context.autoSpaceFollow) ?? false),
            autoRolloverEnabled: (config.context && config.context.autoRolloverEnabled) !== false,
            autoRolloverThreshold: Number(config.context?.autoRolloverThreshold),
            coldStartInjectSummary: (config.context && config.context.coldStartInjectSummary) !== false,
            coldStartInjectRecentTurns: (config.context && config.context.coldStartInjectRecentTurns) !== false,
            nativeTokenLimit: Number(config.context?.nativeTokenLimit),
            // Security red line (v1.5.1): default TRUE, only an explicit operator
            // choice may turn the engine-level consent gate off.
            requireExplicitConsentForTransfer: (config.context && config.context.requireExplicitConsentForTransfer) !== false,
            // v1.9.13: the operator's switches over the 1.9.8–1.9.11 machinery. Each one
            // is bounded and reversible, and its effect shows in the status card above.
            ownership: (config.context && config.context.ownership) || 'auto',
            smartPruneEnabled: (config.context && config.context.smartPrune ? config.context.smartPrune.enabled !== false : true),
            smartPruneOnceFoldAt: Number(config.context?.smartPrune?.onceFoldAt),
            smartPruneThreshold: Number(config.context?.smartPrune?.threshold),
            smartPruneHardStop: Number(config.context?.smartPrune?.hardStopRatio),
            liveCompactEnabled: (config.context && config.context.liveCompact ? config.context.liveCompact.enabled !== false : true),
            // v1.10.36: the knobs added by the A-batch work finally reach the settings page.
            // Before this, `compaction.mode`, `handoff.mode`, the tool-result threshold and
            // the live-turn protection were only settable by hand-editing the profile.
            compactionMode: config.context?.compaction?.mode,
            liveCompactToolResultChars: Number(config.context?.liveCompact?.toolResultChars),
            liveCompactProtectTurns: Number(config.context?.liveCompact?.protectTurns),
            smartPruneIncludeAssistant: Boolean(config.context?.smartPrune?.includeAssistant),
          },
          // v1.9.13: coordinator budgets (ms). 0 for minInterval = no wall-clock floor.
          handoff: {
            // v1.10.36: relay is opt-in; the default stays "open a new conversation".
            mode: config.handoff?.mode,
            minIntervalMs: Number(config.handoff?.minIntervalMs),
            requestBudgetMs: Number(config.handoff?.requestBudgetMs),
            failFastBudgetMs: Number(config.handoff?.failFastBudgetMs),
          },
          // Inverted-index physical limit: bounds read-model memory, never the log.
          index: {
            maxPostingsPerTag: Number(config.index?.maxPostingsPerTag),
          },
          temp: {
            ttlDays: Number(config.temp.ttlDays),
            promotionWindowDays: Number(config.temp.promotionWindowDays),
          },
          eventTimePolicy: config.identity ? config.identity.eventTimePolicy : config.eventTimePolicy,
        };
      }

      /** Every numeric field with its accepted range; the client pre-checks these. */
      const NUMBER_RULES = [
        { key: 'dreamIdleMinutes', label: '空闲判定', min: 1, max: 525600 },
        { key: 'graphMaxEdges', label: '图谱最大边数', min: 100, max: 2000 },
        { key: 'graphMaxNodes', label: '图谱节点上限', min: 10, max: 2000 },
        { key: 'storageBudgetMb', label: '存储预算', min: 10, max: 1000 },
        { key: 'decayHalfLifeDays', label: '记忆半衰期', min: 7, max: 365 },
        { key: 'activeSetCap', label: '活跃标签上限', min: 100, max: 1000 },
        { key: 'maxRecallTopK', label: '检索上限', min: 1, max: 1000 },
        { key: 'retrievalTopK', label: '默认 topK', min: 1, max: 1000 },
        { key: 'context.maxTokens', label: '上下文预算', min: 256, max: 1000000 },
        { key: 'context.maxInjectTokens', label: '单次召回注入上限', min: 256, max: 100000 },
        { key: 'context.threshold', label: '淘汰阈值', min: 0.01, max: 0.99 },
        { key: 'context.target', label: '收敛目标', min: 0, max: 0.98 },
        { key: 'temp.ttlDays', label: 'L2.5 隔离期', min: 1, max: 3650 },
        { key: 'temp.promotionWindowDays', label: '晋升窗口', min: 0, max: 3650 },
        { key: 'rawMinSalience', label: 'raw 最小显著度', min: 0, max: 1 },
        { key: 'rawMaxTotalMb', label: 'raw 总量', min: 16, max: 4096 },
        { key: 'rawRetentionDays', label: 'raw 保留期', min: 1, max: 365 },
        { key: 'deleteGraceHours', label: '删除宽限期', min: 0, max: 168 },
        { key: 'rawMaxScanTurns', label: 'deep_raw 扫描回合上限', min: 500, max: 50000 },
        { key: 'tagTree.midHalfLifeMultiplier', label: 'mid 半衰期倍率', min: 1, max: 10 },
        { key: 'tagTree.midGracePeriodDays', label: 'mid 宽限天数', min: 7, max: 180 },
        { key: 'tagTree.pruneBatchSize', label: '标签树批大小', min: 10, max: 500 },
        { key: 'tagTree.leafDecayFloor', label: 'leaf 衰减地板', min: 0, max: 1 },
        { key: 'context.nativeTokenLimit', label: '原生窗口', min: 512, max: 1000000 },
        { key: 'context.autoRolloverThreshold', label: '交接触发比例', min: 0.5, max: 0.99 },
        { key: 'index.maxPostingsPerTag', label: '单标签索引上限', min: 1, max: 100000 },
        { key: 'tagging.maxTags', label: '自动打标数量', min: 1, max: 5 },
        { key: 'dream.minGroupSize', label: 'Dream 成组最少条数', min: 2, max: 50 },
        { key: 'dream.maxGroupsPerRun', label: 'Dream 单次组数', min: 1, max: 50 },
        { key: 'dream.maxSummaryChars', label: 'Dream 摘要字数', min: 40, max: 2000 },
        { key: 'dream.maxSourceChars', label: 'Dream 来源字数', min: 80, max: 4000 },
        { key: 'dream.maxEventsPerGroup', label: 'Dream 每组条数', min: 2, max: 50 },
        { key: 'dream.llmTimeoutMs', label: 'Dream LLM 超时', min: 500, max: 120000 },
        { key: 'dream.failureThreshold', label: 'Dream 熔断阈值', min: 1, max: 20 },
        { key: 'dream.cooldownMinutes', label: 'Dream 冷却分钟', min: 1, max: 1440 },
        { key: 'dream.compensateAfterHours', label: 'Dream 补偿阈值', min: 1, max: 720 },
        { key: 'l2Merge.minGroupSize', label: 'L2 合并成组条数', min: 2, max: 20 },
        { key: 'l2Merge.maxGroupsPerRun', label: 'L2 合并单次组数', min: 1, max: 50 },
        { key: 'l2Merge.maxSummaryChars', label: 'L2 合并字数上限', min: 100, max: 2000 },
      ];

      /**
       * Tool schema pruning catalog (mirrors src/config.js TOOL_SUFFIXES +
       * CORE_TOOL_SUFFIXES). `core: true` tools are shown checked+disabled: the
       * server rejects disabling them with MEM_E_INVALID_TOOL_NAME, and without
       * remember/recall/admin the plugin cannot be operated at all.
       */
      const TOOL_CATALOG = [
        { name: 'remember', core: true, hint: '核心：写入记忆。关闭后系统无法记录任何事实，因此不可关闭。' },
        { name: 'recall', core: true, hint: '核心：检索记忆。关闭后模型无法召回任何历史，因此不可关闭。' },
        { name: 'admin', core: true, hint: '核心：状态/维护/管理入口。关闭后无法观测或修复存储，因此不可关闭。' },
        { name: 'checkpoint', core: false, hint: '低频：记录单一进行中的重任务快照。需要任务续跑时再打开。' },
        { name: 'capture', core: false, hint: '低频：手动写入一条原始回合取证。raw 自动捕获不依赖它，可安全关闭。' },
        { name: 'bulk_ingest', core: false, hint: '低频：批量导入。只在一次性迁移/建库时使用，日常可关闭。' },
        { name: 'reinforce', core: false, hint: '低频：强化/复习一条记忆并推进间隔重复。不做间隔重复可关闭。' },
        { name: 'forget', core: false, hint: '低频：两阶段删除。需要模型自主遗忘时保留；保留人工删除可关闭。' },
        { name: 'space_transfer', core: false, hint: '低频：跨空间迁移（需用户显式授权）。只在多空间协作时需要。' },
        { name: 'transfer_to_global', core: false, hint: '低频：迁移到 global 空间（需用户显式授权）。不用全局空间可关闭。' },
      ];

      const readPath = (object, dotted) => dotted.split('.').reduce((cursor, part) => (cursor == null ? cursor : cursor[part]), object);

      /**
       * StorageMigratorUI (UI_TASK_1): PHYSICAL dataDir migration only.
       *
       * This is SYSTEM/DATA MANAGEMENT, not business memory transfer. It owns the
       * A/B double-buffer copy: POST { dataDir } -> 202 state=migrating -> the
       * panel/phase card renders progress -> verified swap. The OLD directory is
       * kept as a backup.
       *
       * Fail-Fast: empty / relative / same-as-current / inside-current / disk-root
       * targets are rejected here AND by the backend
       * (MEM_E_MIGRATION_PATH, non-empty target -> MEM_E_MIGRATION_TARGET_BUSY)
       * before any background job starts; a rejected request never touches either
       * directory.
       */
      function StorageMigratorUI(props) {
        const currentDataDir = (props.config && props.config.dataDir) || '';
        const [target, setTarget] = React.useState('');
        const [busy, setBusy] = React.useState(false);
        const [status, setStatus] = React.useState(null);

        const start = async () => {
          const problem = migrationPathProblem({ from: currentDataDir, to: target });
          if (problem) {
            setStatus({ tone: 'error', text: problem });
            return;
          }
          setBusy(true);
          setStatus(null);
          try {
            // dataDir travels ALONE: it is a migration request, not a config patch.
            const { status: httpStatus, body } = await getJson(API.config, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ patch: { dataDir: target.trim() } }),
            });
            if (body && body.ok === true) {
              setStatus({ tone: 'warn', text: `迁移已启动（state=migrating）：${body.migration?.to ?? target.trim()}；旧目录保留为备份` });
              announce('reconnect');
            } else {
              const error = (body && body.error) || {};
              setStatus({ tone: 'error', text: `${error.code || 'MEM_E_MIGRATION'}: ${error.message || `HTTP ${httpStatus}`}` });
            }
          } catch (error) {
            setStatus({ tone: 'error', text: String((error && error.message) || error) });
          } finally {
            setBusy(false);
          }
        };

        return h(
          Section,
          {
            title: '系统级 · 存储位置迁移（dataDir / A-B 双缓冲）',
            hint: '仅搬迁物理存储目录，与业务记忆的跨空间转移完全无关。后台复制 + 校验通过后才切换；迁移期间 state=migrating，写入暂停；旧目录保留为备份（可手动删除）。',
          },
          h('div', { style: { ...bodyMutedStyle, marginBottom: 6 } }, `当前目录：${currentDataDir || '—'}`),
          h(TextInput, {
            label: '目标目录（绝对路径，必须为空）',
            hint: '严格校验：绝对路径、不能等于当前目录、不能是当前目录的子目录、不能是磁盘根、目标必须为空或不存在；非法即 fail-fast，旧目录不动。',
            value: target,
            onChange: (value) => setTarget(value),
            disabled: busy || props.disabled === true,
          }),
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 'var(--mem-5)', marginTop: 4, flexWrap: 'wrap' } },
            h(
              'button',
              {
                type: 'button',
                onClick: start,
                disabled: busy || props.disabled === true,
                style: {
                  padding: '6px 14px',
                  borderRadius: 'var(--mem-r-md)',
                  border: `1px solid ${palette.accent}`,
                  background: 'transparent',
                  color: palette.accent,
                  cursor: busy ? 'default' : 'pointer',
                  fontSize: 'var(--mem-fs-body)',
                },
              },
              busy ? '启动中…' : '启动迁移',
            ),
            status ? h('span', { style: { fontSize: 'var(--mem-fs-sm)', color: status.tone === 'error' ? palette.danger : palette.warn } }, status.text) : null,
          ),
        );
      }

      /**
       * v1.5.6: one-click install of the GitHub multi-space engine.
       *
       * The browser cannot run pnpm; this posts {confirm:true} to the Host route,
       * which delegates to pluginManager.installBundle(). The human confirm dialog is
       * here; the server ALSO refuses without confirm so a stray request cannot
       * mutate the profile.
       */
      function OrchestratorInstallCard({ installed, reason = null }) {
        const [busy, setBusy] = React.useState(false);
        const [result, setResult] = React.useState(null);
        const install = async () => {
          if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
            const ok = window.confirm('从 GitHub 安装 dsh-layers-orchestrator？这会修改当前 profile，并可能要求重启 DSH。');
            if (!ok) return;
          }
          setBusy(true);
          setResult(null);
          try {
            const { status: httpStatus, body } = await getJson(API.orchestratorInstall, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ confirm: true }),
            });
            setResult({ httpStatus, ...(body && typeof body === 'object' ? body : {}), state: (body && (body.installState ?? body.state)) || 'unknown' });
          } catch (error) {
            setResult({ ok: false, state: 'network', message: String((error && error.message) || error) });
          } finally {
            setBusy(false);
          }
        };
        const resultText = result
          ? result.ok
            ? result.restartRequired
              ? '安装完成：重启 DSH 后生效。'
              : '安装完成并已激活。'
            : result.state === 'already-installed'
              ? '已经安装并启用。'
              : result.state === 'manual'
                ? '当前宿主未提供插件管理器，请按下方步骤手动安装。'
                : `安装失败：${result.problem || result.code || result.state || 'unknown'}${result.message ? ' — ' + result.message : ''}`
          : '';
        return h(
          Section,
          {
            title: '多空间引擎（dsh-orchestrator）',
            hint: '从 GitHub 安装 dsh-layers-orchestrator：联邦标签、跨空间去重、多空间路由与迁移都由它提供。安装会修改当前 profile（pnpm），完成后可能需要重启 DSH。',
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 'var(--mem-5)', flexWrap: 'wrap' } },
            installed
              ? h('span', { style: bodyMutedStyle }, '已安装并启用（capabilities.spaces=true）')
              : h(
                  'button',
                  { type: 'button', style: smallButtonStyle, onClick: install, disabled: busy },
                  busy ? '安装中…' : '从 GitHub 安装 dsh-orchestrator',
                ),
            // v1.6.7 (M6): the three reasons are not the same problem, and only one of
            // them is fixable by installing something.
            !installed && reason === 'disabled-by-config'
              ? h(
                  'span',
                  { style: { ...labelStyle, marginBottom: 0, color: palette.muted } },
                  '当前被配置关闭：features.layers=false（引擎按严格单目录运行）',
                )
              : null,
            h(
              'a',
              {
                href: 'https://github.com/382quaii/dsh-Layers-Orchestrator',
                target: '_blank',
                rel: 'noreferrer',
                style: { ...labelStyle, marginBottom: 0, textDecoration: 'underline', color: palette.accent },
              },
              'GitHub 仓库 ↗',
            ),
          ),
          resultText ? h('div', { style: { ...labelStyle, marginTop: 6, marginBottom: 0 } }, resultText) : null,
          result && Array.isArray(result.steps) && result.steps.length > 0
            ? h(
                'pre',
                {
                  style: {
                    marginTop: 6,
                    padding: 8,
                    borderRadius: 'var(--mem-r-md)',
                    border: `1px solid ${palette.border}`,
                    fontSize: 'var(--mem-fs-caption)',
                    whiteSpace: 'pre-wrap',
                    userSelect: 'text',
                  },
                },
                result.steps.join('\n'),
              )
            : null,
        );
      }

      /**
       * v1.7.2: the settings page is no longer one 1200-line function. Five groups, one rail
       * item each; `visibleInSimple` makes the 简洁模式 promise (身份 / 上下文窗口 / 存储迁移 /
       * 原始回合留存) declarative instead of a `simpleMode &&` scattered across the JSX.
       */
      /**
       * v1.7.4: 图谱与光效。节点上限决定「最少事件先出局」的截断点；光效把 recall
       * 命中的标签点亮（强/弱/脉冲三级），颜色默认由主题强调色派生。
       */
      function SettingsGraphGroup(bag) {
        const { draft, edit, disabled } = bag;
        const ui = draft.ui || {};
        return [
          h(
            Section,
            { title: '图谱规模', hint: '节点按「事件数最少优先」隐藏，事件最多的标签永远保留；被隐藏的数量会在图标题里以 +N 提示。' },
            // v1.11.21 (P8.2 收口): graph size is schema-driven now.
            ...SchemaNumberFields({ bag, paths: ['graphMaxNodes', 'graphMaxEdges'] }),
          ),
          h(
            Section,
            { title: 'recall 光效', hint: '记忆被 recall 命中时对应标签强光亮起、相邻标签弱亮；新写入的标签脉冲一次（620ms），2.4 秒后自动淡出。' },
            h(Toggle, {
              label: '启用光效',
              hint: '关闭后图谱不再随 recall 亮起（静态偏好或低性能设备）。',
              checked: ui.graphGlowEnabled !== false,
              onChange: (value) => edit('ui.graphGlowEnabled', value),
              disabled,
            }),
            h(Select, {
              label: '预设色（ui.graphGlowPreset）',
              hint: 'accent 跟随主题强调色（默认，白底也够对比）；vivid / warm 为高对比预设。',
              value: ui.graphGlowPreset || 'accent',
              options: [
                { value: 'accent', label: 'accent — 跟随主题强调色（默认）' },
                { value: 'vivid', label: 'vivid — 冷绿高对比' },
                { value: 'warm', label: 'warm — 暖橙高对比' },
              ],
              onChange: (value) => edit('ui.graphGlowPreset', value),
              disabled,
            }),
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 'var(--mem-5)', flexWrap: 'wrap', margin: '6px 0 12px' } },
              h('div', { style: { ...labelStyle, marginBottom: 0, flex: '1 1 220px' } }, '自定义光色（ui.graphGlowCustom）'),
              h('input', {
                type: 'color',
                value: normalizeHex(ui.graphGlowCustom) || '#4f8cff',
                disabled,
                onChange: (evt) => edit('ui.graphGlowCustom', evt.target.value),
                style: { width: 44, height: 28, padding: 2, border: `1px solid ${palette.border}`, borderRadius: 'var(--mem-r-md)', background: 'transparent' },
              }),
              h(
                'button',
                { type: 'button', style: smallButtonStyle, disabled, onClick: () => edit('ui.graphGlowCustom', '') },
                '恢复跟随预设',
              ),
            ),
            h(Select, {
              label: '画布底色（ui.graphCanvasTint）',
              hint: 'auto 给一层极淡底色提高对比；none 完全透明，跟随主题；tint 稍强。',
              value: ui.graphCanvasTint || 'auto',
              options: [
                { value: 'auto', label: 'auto — 极淡底色（默认）' },
                { value: 'tint', label: 'tint — 更明显的底色' },
                { value: 'none', label: 'none — 透明' },
              ],
              onChange: (value) => edit('ui.graphCanvasTint', value),
              disabled,
            }),
          ),
          h(
            Section,
            { title: '活动流', hint: '光效读取的是最近的 recall / capture 事件（不含敏感标签）。持久化只影响重启后能否回放，默认关闭。' },
            h(Toggle, {
              label: '活动流落盘（ui.graphActivityPersist）',
              hint: '默认关闭：活动只在内存里，重启即清空。打开后写入 state/activity.json，重启仍能看到最近的闪烁历史。',
              checked: Boolean(ui.graphActivityPersist),
              onChange: (value) => edit('ui.graphActivityPersist', value),
              disabled,
            }),
          ),
        ];
      }

      const SETTINGS_GROUPS = [
        { id: 'identity', label: '身份与行为', hint: '人格锚点 · 空闲行为', visibleInSimple: true },
        { id: 'context', label: '上下文与注入', hint: '窗口记账 · 注入形态 · 检索 · 调度', visibleInSimple: true },
        { id: 'ingest', label: '摄入与蒸馏', hint: '打标 · 工具裁剪 · 能力开关 · Dream / L2 合并 / L2.5', visibleInSimple: false },
        { id: 'retention', label: '留存与归档', hint: 'raw 冷热分层 · 标签树 · 老化 · 存储图谱 · 删除复习', visibleInSimple: true },
        { id: 'graph', label: '图谱与光效', hint: '节点上限 · recall 光效 · 预设色 · 画布底色 · 活动持久化', visibleInSimple: false },
        { id: 'space', label: '空间与存储', hint: '多空间路由 · 会话交接 · 数据目录迁移', visibleInSimple: true },
      ];

      /**
       * v1.7.2 settings refactor: the "身份与行为" group body. Moved verbatim out of
       * MemorySettings; every name it used is destructured from the shared bag, so not a
       * single character inside the JSX had to change.
       */
      /**
       * v1.15.0 simple mode: three plain-language questions for first-time users.
       * No config key names, no token / L1/L2 jargon — the expert mode keeps those.
       */
      function SettingsSimpleWhatGroup(bag) {
        const { draft, edit, disabled } = bag;
        return [
          h(
            Section,
            { title: '自动记录' },
            h(Select, {
              label: '自动记住对话',
              hint: '不自动记：只能用 memory_remember 手动写入；只记重点：你明确的要求、规则与重要决定；全部记：每一轮都记，更完整也更占空间。',
              value: draft.rawMode,
              options: [
                { value: 'off', label: '不自动记' },
                { value: 'salience', label: '只记重点（推荐）' },
                { value: 'all', label: '全部记' },
              ],
              onChange: (value) => edit('rawMode', value),
              disabled,
            }),
            h(Toggle, {
              label: '空闲时自动整理记忆',
              hint: '长时间不用时，把重复的经验合并成一条，越用越准（推荐打开）。',
              checked: draft.enableDream,
              onChange: (value) => edit('enableDream', value),
              disabled,
            }),
          ),
        ];
      }

      function SettingsSimpleHowManyGroup(bag) {
        const { draft, edit, disabled } = bag;
        const withCurrent = (presets, actual) => {
          const value = String(actual);
          if (presets.some((option) => option.value === value)) return presets;
          return [{ value, label: `当前 — ${actual}` }, ...presets];
        };
        const actualBudget = Number(draft.context.maxTokens) || 4000;
        const actualTopK = Number(draft.retrievalTopK) || 5;
        const actualSize = Number(draft.rawMaxTotalMb) || 200;
        const budgetOptions = withCurrent(
          [
            { value: '2000', label: '小 — 日常够用' },
            { value: '4000', label: '中 — 推荐' },
            { value: '8000', label: '大 — 细节更多' },
          ],
          actualBudget,
        );
        const topKOptions = withCurrent(
          [
            { value: '3', label: '少 — 3 条' },
            { value: '5', label: '中 — 5 条（推荐）' },
            { value: '8', label: '多 — 8 条' },
          ],
          actualTopK,
        );
        const sizeOptions = withCurrent(
          [
            { value: '50', label: '小 — 50 MB' },
            { value: '200', label: '中 — 200 MB（推荐）' },
            { value: '1024', label: '大 — 1 GB' },
          ],
          actualSize,
        );
        return [
          h(
            Section,
            { title: '记多少' },
            h(Select, {
              label: '记忆占用',
              hint: '越大越能记住细节，每次对话消耗也越多；不确定就选「中」。',
              value: String(actualBudget),
              options: budgetOptions,
              onChange: (value) => {
                const n = Number(value) || 4000;
                edit('context.maxTokens', n);
                edit('context.maxInjectTokens', Math.round(n / 2));
              },
              disabled,
            }),
            h(Select, {
              label: '一次最多回忆几条',
              hint: '每次回答前自动带入几条相关记忆；不确定就选「中」。',
              value: String(actualTopK),
              options: topKOptions,
              onChange: (value) => edit('retrievalTopK', Number(value) || 5),
              disabled,
            }),
            h(Select, {
              label: '最多占用多少空间',
              hint: '超过后停止保存新的原始对话；一般选「中」即可。',
              value: String(actualSize),
              options: sizeOptions,
              onChange: (value) => edit('rawMaxTotalMb', Number(value) || 200),
              disabled,
            }),
          ),
        ];
      }

      function SettingsSimpleUseGroup(bag) {
        const { draft, edit, disabled } = bag;
        return [
          h(
            Section,
            { title: '怎么用' },
            h(Toggle, {
              label: '让 AI 主动想起相关记忆',
              hint: '开启后，回答前会自动带上最相关的几条记忆。',
              checked: draft.context.injectPrompt,
              onChange: (value) => edit('context.injectPrompt', value),
              disabled,
            }),
          ),
          h(
            Section,
            { title: '第一次使用？' },
            h(
              'div',
              { style: { fontSize: 'var(--mem-fs-body)', lineHeight: 1.7 } },
              '想把以前的对话整理进记忆：打开「记忆面板 → 总览」，在最上面的「收录本会话」里选择会话，点「开始收录」。',
            ),
          ),
        ];
      }

      function SettingsIdentityGroup(bag) {
        const { activeSpace, state, configState, serverConfig, shellState, draft, status, saving, settingsMode, simpleMode, escapeStatus, escapeBusy, statsPayload, sessionPanel, reportedSpace, displayedSpace, edit, disabled, resetHandoffState } = bag;
        return [
          h(
            Section,
            { title: '身份' },
            h(Select, {
              label: '事件时间策略（identity.eventTimePolicy）',
              hint: 'content：由内容推导；explicit：调用方必须提供；ingest：使用写入时刻。',
              value: draft.eventTimePolicy,
              options: EVENT_TIME_OPTIONS,
              onChange: (value) => edit('eventTimePolicy', value),
              disabled,
            }),
          ),
          h(
            Section,
            { title: '行为', hidden: simpleMode },
            h(Toggle, {
              label: '空闲时自动整理（Dream）',
              hint: `连续 ${draft.dreamIdleMinutes} 分钟没有记忆工具调用后跑一次维护（与 Cron 共用同一入口）。`,
              checked: draft.enableDream,
              onChange: (value) => edit('enableDream', value),
              disabled,
            }),
            h(Toggle, {
              label: '反思提示（Reflection）',
              hint: '连续工具调用达到阈值后，在提示里追加自我检查。',
              checked: draft.enableReflection,
              onChange: (value) => edit('enableReflection', value),
              disabled,
            }),
            h(Toggle, {
              label: '提示词简报（briefing）',
              hint: '在系统提示里放入一行记忆状态摘要。',
              checked: draft.briefing,
              onChange: (value) => edit('briefing', value),
              disabled,
            }),
            h(Toggle, {
              label: '提示注入（promptSection）',
              hint: '注册 memory 提示段，教模型何时写、何时读。',
              checked: draft.promptSection,
              onChange: (value) => edit('promptSection', value),
              disabled,
            }),
            h(Toggle, {
              label: '启动后立即维护（autoMaintainOnBoot）',
              checked: draft.autoMaintainOnBoot,
              onChange: (value) => edit('autoMaintainOnBoot', value),
              disabled,
            }),
            h(Toggle, {
              label: '日记 / 月记工具（diaryTool）',
              hint: '开启后多注册 memory_diary 工具（读 Dream 日记/月记）。默认关：关着不花任何额外 token；每开一个工具 schema 每轮都要付提示词 token。',
              checked: Boolean(draft.diaryTool),
              onChange: (value) => edit('diaryTool', value),
              disabled,
            }),
          ),
          // Tool schema pruning (v1.5.3): every enabled tool pays its JSON schema
          // in prompt tokens on every turn. Disabled entries are validated server
          // side (unknown/core names abort activation), so the save cannot lie.
        ];
      }

      /**
       * v1.7.2 settings refactor: the "上下文与注入" group body. Moved verbatim out of
       * MemorySettings; every name it used is destructured from the shared bag, so not a
       * single character inside the JSX had to change.
       */
      function SettingsContextGroup(bag) {
        const { activeSpace, state, configState, serverConfig, shellState, draft, status, saving, settingsMode, simpleMode, escapeStatus, escapeBusy, statsPayload, sessionPanel, reportedSpace, displayedSpace, edit, disabled, resetHandoffState } = bag;
        return [
          h(
            Section,
            { title: '上下文窗口' },
            h(Field, {
              label: '预算（token）',
              hint: '日常 4000；长视频或重构时建议 8000 - 12000。',
              value: draft.context.maxTokens,
              min: 256,
              max: 1000000,
              step: 256,
              onChange: (value) => edit('context.maxTokens', value),
              disabled,
            }),
            h(Field, {
              label: '单次召回注入上限（token）',
              hint: '一次 recall 返回 JSON 的硬上限（默认 4000，256 – 100000）。超限会截断并带 truncated:true，绝不静默超发。',
              value: draft.context.maxInjectTokens,
              min: 256,
              max: 100000,
              step: 256,
              onChange: (value) => edit('context.maxInjectTokens', value),
              disabled,
            }),
            // v1.11.17 (P8.2): rendered from the host schema + SCHEMA_NUMBER_UI.
            ...SchemaNumberFields({ bag, paths: ['context.threshold'] }),
            h(Field, {
              label: '收敛目标',
              value: draft.context.target,
              min: 0.05,
              max: 0.98,
              step: 0.01,
              onChange: (value) => edit('context.target', value),
              disabled,
            }),
            h(Toggle, {
              label: '注入上下文预算段（context.injectPrompt）',
              checked: draft.context.injectPrompt,
              onChange: (value) => edit('context.injectPrompt', value),
              disabled,
            }),
            // v1.6.7 M1: pointer lines by default. `full` is kept as the escape hatch
            // for anyone who wants the old body rendering back.
            h(Select, {
              label: '记忆块注入形态（context.injectMode）',
              hint: '索引（推荐）：每块只注入 eventId + 标签 + 标题，正文按需用 recall 取；占用已用窗口的 1/10 不到。全文：沿用旧版渲染，正文直接进 Prompt（更费 Token）。',
              value: draft.context.injectMode === 'full' ? 'full' : 'index',
              options: [
                { value: 'index', label: '索引（eventId + 标签 + 标题）' },
                { value: 'full', label: '全文（旧版渲染）' },
              ],
              onChange: (value) => edit('context.injectMode', value),
              disabled,
            }),
            h(Field, {
              label: '提示静默阈值（context.hintsIdleSilenceAfter）',
              hint: '同一标签连续展示这么多次且从未带来一次 recall，就永久不再出现。默认 8。',
              value: draft.context.hintsIdleSilenceAfter,
              min: 1,
              max: 100,
              step: 1,
              onChange: (value) => edit('context.hintsIdleSilenceAfter', value),
              disabled,
            }),
            h(Toggle, {
              label: '注入当前状态行（context.statePointer.enabled）',
              hint: '在 Prompt 末尾注入一行「仓库 HEAD · 窗口压力」，总长 ≤ maxChars。',
              checked: Boolean(draft.context.statePointer && draft.context.statePointer.enabled),
              onChange: (value) =>
                edit('context.statePointer', { ...(draft.context.statePointer || {}), enabled: value }),
              disabled,
            }),
          ),
          h(
            Section,
            { title: '检索', hint: '默认 topK 不得超过检索上限。', hidden: simpleMode },
            h(Field, {
              label: '默认 topK（retrieval.topK）',
              value: draft.retrievalTopK,
              min: 1,
              max: 1000,
              step: 1,
              onChange: (value) => edit('retrievalTopK', value),
              disabled,
            }),
            h(Field, {
              label: '检索上限（maxRecallTopK）',
              value: draft.maxRecallTopK,
              min: 1,
              max: 1000,
              step: 1,
              onChange: (value) => edit('maxRecallTopK', value),
              disabled,
            }),
          ),
          h(
            Section,
            { title: '调度', hidden: simpleMode },
            h(TextInput, {
              label: '维护 Cron（5 段）',
              hint: '例：0 */6 * * *（每 6 小时）。非法表达式会被后端拒绝。',
              value: draft.maintenanceCron,
              onChange: (value) => edit('maintenanceCron', value),
              disabled,
            }),
            h(Field, {
              label: '空闲判定（分钟）',
              value: draft.dreamIdleMinutes,
              min: 1,
              max: 525600,
              step: 1,
              onChange: (value) => edit('dreamIdleMinutes', value),
              disabled,
            }),
          ),
        ];
      }

      /**
       * v1.7.2 settings refactor: the "摄入与蒸馏" group body. Moved verbatim out of
       * MemorySettings; every name it used is destructured from the shared bag, so not a
       * single character inside the JSX had to change.
       */
      function SettingsIngestGroup(bag) {
        const { activeSpace, state, configState, serverConfig, shellState, draft, status, saving, settingsMode, simpleMode, escapeStatus, escapeBusy, statsPayload, sessionPanel, reportedSpace, displayedSpace, edit, disabled, resetHandoffState, foldOrder } = bag;
        return [
          h(
            Section,
            {
              title: '入库自动打标（Pre-Ingest Tagging）',
              hint: '模型手传 tags 优先；未传 tags 时由引擎从内容形态提取 1–2 个锚点（错误类型 / errno / 代码块语言 / HTTP 状态 / 文件路径 / 任务语句）。raw 保持纯净，锚点直接进 L1.5 索引；提取不到只记 MEM_E_AUTO_TAG_MISS 警告，不阻断写入。',
              hidden: simpleMode,
            },
            h(Toggle, {
              label: '启用引擎侧自动打标（tagging.autoTag）',
              checked: draft.tagging.autoTag,
              onChange: (value) => edit('tagging.autoTag', value),
              disabled,
            }),
            h(Field, {
              label: '最多自动标签数（tagging.maxTags）',
              hint: '1 – 5，默认 2。只影响未手传 tags 的写入。',
              value: draft.tagging.maxTags,
              min: 1,
              max: 5,
              step: 1,
              onChange: (value) => edit('tagging.maxTags', value),
              disabled,
            }),
          ),
          h(
            Section,
            {
              title: '工具 schema 裁剪（tools.disabled）',
              hint: '每个工具定义都会在每轮提示中占用固定 schema token。裁剪低频工具可降低底座税；核心工具 remember / recall / admin 不可关闭。保存后写回配置，下次宿主启动（或重载插件）时真正跳过注册。',
              hidden: simpleMode,
            },
            h(
              'div',
              { style: { ...bodyMutedStyle, marginBottom: 6 } },
              `已裁剪 ${Array.isArray(draft.tools.disabled) ? draft.tools.disabled.length : 0} 个 · 下次启动注册 ${TOOL_CATALOG.length - (Array.isArray(draft.tools.disabled) ? draft.tools.disabled.length : 0)} 个（核心 3 个始终保留）`,
            ),
            TOOL_CATALOG.map((tool) => {
              const disabledList = Array.isArray(draft.tools.disabled) ? draft.tools.disabled : [];
              const enabled = tool.core || !disabledList.includes(tool.name);
              return h(Toggle, {
                key: tool.name,
                label: `${tool.name}（${tool.core ? '核心 · 不可关闭' : '低频 · 可裁剪'}）`,
                hint: `${tool.hint}${tool.core ? '' : ' 关闭后该工具不注册、提示词也不再宣传它。'}`,
                checked: enabled,
                disabled: tool.core || disabled,
                onChange: (value) => {
                  const next = new Set(Array.isArray(draft.tools.disabled) ? draft.tools.disabled : []);
                  if (value) next.delete(tool.name);
                  else next.add(tool.name);
                  edit('tools.disabled', [...next]);
                },
              });
            }),
          ),
          h(
            Section,
            {
              title: '可选能力（微内核边界）',
              hint: '关闭分层后，本体退化为严格单目录核心：targetSpaceId 只能是 default，迁移工具与 /transfer 路由返回 MEM_E_FEATURE_DISABLED。跨空间迁移必须同时启用分层。保存后立即生效；工具注册在下次宿主启动/重载时真正移除。',
              hidden: simpleMode,
            },
            h(Toggle, {
              // v1.9.0: the canonical key is features.layers; multiSpace is its
              // deprecated alias and the resolver keeps the two mirrored.
              label: '启用分层（features.layers）',
              hint: '会话 / 项目 / 全局三层目录由 dsh-layers-orchestrator 决定；关闭后只保留单一物理目录。',
              checked: draft.features.layers,
              onChange: (value) => edit('features.layers', value),
              disabled,
            }),
            h(Toggle, {
              label: '允许跨层迁移（features.crossSpaceTransfer）',
              hint: '关闭后 space_transfer / transfer_to_global 工具不再注册，迁移路由直接拒绝。',
              checked: draft.features.crossSpaceTransfer,
              onChange: (value) => edit('features.crossSpaceTransfer', value),
              disabled: disabled || !draft.features.layers,
            }),
            h(Toggle, {
              label: '跨层召回聚合（features.crossSpaceRecall，默认关）',
              hint: '开启后每次 recall 会查询所有已打开目录并合并命中（月记可遮住它拥有的其他空间事件）；代价是每次召回多查 N 个目录。',
              checked: draft.features.crossSpaceRecall,
              onChange: (value) => edit('features.crossSpaceRecall', value),
              disabled: disabled || !draft.features.layers,
            }),
          ),
          simpleMode
            ? null
            : h(OrchestratorInstallCard, {
                installed: Boolean(state.payload && state.payload.capabilities && state.payload.capabilities.layers === true),
                // v1.6.7 (M6): render WHY it is off, so "I enabled layers but nothing
                // happened" is answered right here instead of looking like a silent bug.
                reason:
                  (state.payload && state.payload.capabilities && state.payload.capabilities.layerReason) ||
                  (state.payload && state.payload.capabilities && state.payload.capabilities.layers === true
                    ? 'active'
                    : 'orchestrator-missing'),
              }),
          h(
            Section,
            {
              title: '离线 Dream（LLM 蒸馏）',
              hint: 'Dream 在空闲/补偿时蒸馏同标签经验；失败会本地降级并记 MEM_E_DREAM_LLM_FALLBACK。Endpoint / Model / API Key 只从 profile 配置或 DSH_DREAM_LLM_* 环境变量注入，绝不会下发到浏览器，也不能在此页填写。',
              hidden: simpleMode,
            },
            h(Toggle, {
              label: '启用 LLM 提炼（dream.useLlm）',
              hint: '关闭后只用本地启发式合并（时间范围 + 去重文本），不发任何网络请求。',
              checked: draft.dream.useLlm,
              onChange: (value) => edit('dream.useLlm', value),
              disabled,
            }),
            h(Toggle, {
              // v1.9.1: the transport, not a credential. On by default, so Dream
              // distils with the model this Host is already signed in to.
              label: '用当前宿主模型做提炼（dream.llm.useHost）',
              hint: '默认开启：直接调用 DSH 当前选中的模型，不需要填 endpoint 或 API key。关闭后才需要配置 dream.llm.baseUrl/model（在 profile 或 DSH_DREAM_LLM_* 环境变量里），否则退回本地启发式。',
              checked: draft.dream.llmUseHost,
              onChange: (value) => edit('dream.llm.useHost', value),
              disabled: disabled || !draft.dream.useLlm,
            }),
            h(Field, {
              // v1.9.2: the fix for `llm-truncated` — a reasoning model needs room to
              // think AND to answer; deriving this from maxSummaryChars was too small.
              label: 'LLM 输出预算（tokens，dream.llm.maxTokens）',
              hint: '一次提炼允许模型输出的上限。出现 llm-truncated（模型还没写完 JSON 就被截断）时先调大这里；推理型模型建议 1500 以上。',
              value: draft.dream.llmMaxTokens,
              min: 128,
              max: 16000,
              step: 1,
              onChange: (value) => edit('dream.llm.maxTokens', value),
              disabled: disabled || !draft.dream.llmUseHost,
            }),
            // v1.11.20 (P8.2 逐组迁移): Dream numeric knobs are schema-driven now.
            ...SchemaNumberFields({
              bag,
              paths: [
                'dream.minGroupSize',
                'dream.maxGroupsPerRun',
                'dream.maxSummaryChars',
                'dream.maxSourceChars',
                'dream.maxEventsPerGroup',
                'dream.llmTimeoutMs',
                'dream.failureThreshold',
                'dream.cooldownMinutes',
                'dream.compensateAfterHours',
              ],
            }),
            h(Toggle, {
              label: '只在低谷窗口跑 LLM Dream（dream.onlyLowValley）',
              hint: '北京时间工作日 09–12、14–18 为高峰；其余时段与周末才发起 LLM 调用。关闭后任何时段都可能调用。',
              checked: draft.dream.onlyLowValley,
              onChange: (value) => edit('dream.onlyLowValley', value),
              disabled,
            }),
          ),
          h(
            Section,
            {
              title: 'L2 多合一蒸馏',
              hint: '维护时把同一标签下的重复经验合并成一条：pinned 只与 pinned 合并、普通只与普通合并，永不混组；全局大标签只保留为 meta.global_tags，不写入倒排索引。原始记录标记为已合并（state/l2-merge.json），仍可追溯。',
              hidden: simpleMode,
            },
            h(Toggle, {
              label: '启用 L2 合并（l2Merge.enabled）',
              checked: draft.l2Merge.enabled,
              onChange: (value) => edit('l2Merge.enabled', value),
              disabled,
            }),
            // v1.11.20 (P8.2 逐组迁移): L2 merge numeric knobs are schema-driven now.
            ...SchemaNumberFields({
              bag,
              paths: ['l2Merge.minGroupSize', 'l2Merge.maxGroupsPerRun', 'l2Merge.maxSummaryChars'],
            }),
          ),
          h(
            Section,
            { title: 'L2.5 趋势隔离', hidden: simpleMode },
            // v1.11.19 (P8.2 逐组迁移): L2.5 隔离期/晋升窗口由 schema 表生成。
            ...SchemaNumberFields({ bag, paths: ['temp.ttlDays', 'temp.promotionWindowDays'] }),
          ),
          // v1.9.13: the four versions of machinery (1.9.8–1.9.11) finally have switches.
          // Every control here maps to a key that is BOTH whitelisted by webRoutes and
          // resolved by resolveConfig — the three-way test enforces that, so a slider can
          // never render and silently not save.
          h(
            Section,
            { title: '折叠与交接（1.9.8–1.9.13）', hidden: simpleMode },
            h(Select, {
              label: '折叠归属（context.ownership）',
              hint: 'auto（默认）：探测到别的插件在折叠就让出 smartPrune/liveCompact，只保留交接；lone：无论谁在场都由海马体折叠——★ 选 lone 前请确认宿主 compaction 仍然启用：插件被市场禁用/删除后，它是唯一的兜底，关掉它 + 没有插件 = 上下文无限增长（billion-context）。shared：只观察，不折叠也不交接。',
              value: draft.context.ownership,
              options: OWNERSHIP_OPTIONS,
              onChange: (value) => edit('context.ownership', value),
              disabled,
            }),
            h(Toggle, {
              label: '允许一次性折叠（context.smartPrune.enabled）',
              hint: '关掉后海马体不再改写上下文表面；交接仍按真实比例触发，只是没有「先缩一次」的那一步。',
              checked: draft.context.smartPruneEnabled,
              onChange: (value) => edit('context.smartPruneEnabled', value),
              disabled,
            }),
            // v1.11.17 (P8.2): onceFoldAt + the two fold thresholds were previously
            // invisible (no control) AND unsaved (no buildPatch entry); the schema-driven
            // block renders all three and the save map now carries threshold/hardStop.
            ...SchemaNumberFields({
              bag,
              paths: [
                'context.smartPrune.onceFoldAt',
                'context.smartPrune.threshold',
                'context.smartPrune.hardStopRatio',
              ],
            }),
            h('div', {
              // v1.10.38（设置页 P1）：把四条阈值线的关系摆在字段旁边。
              style: { ...bodyMutedStyle, color: foldOrder.ok ? palette.muted : palette.danger },
            },
              `${foldOrder.ok ? '✓' : '✗'} 阈值顺序：一次折叠 ${draft.context.smartPruneOnceFoldAt} ≤ 折叠 ${draft.context.smartPruneThreshold} < 硬停 ${draft.context.smartPruneHardStop} ≤ 交接 ${draft.context.autoRolloverThreshold}` +
                (foldOrder.errors[0]
                  ? ` —— ${foldOrder.errors[0]}`
                  : foldOrder.warnings[0]
                    ? ` —— 注意：${foldOrder.warnings[0]}`
                    : ''),
            ),
            h(Toggle, {
              label: '指针化超大工具结果（context.liveCompact.enabled）',
              hint: '把单个超长工具结果换成头尾 + 可恢复指针。与宿主 tool-result-pruner 同时开启会重复裁剪，auto 归属下会自动让出。',
              checked: draft.context.liveCompactEnabled,
              onChange: (value) => edit('context.liveCompactEnabled', value),
              disabled,
            }),
            h(Select, {
              label: '折叠通道（context.compaction.mode）',
              hint: 'pointer（默认）：自家逐节点折叠，不依赖宿主后端；host：把就地压缩交给官方 ctx.compaction（宿主 compaction-basic 在 0.8 用摘要替换整段）；off：完全不折。host 模式下没有后端会自动回落 pointer。',
              value: draft.context.compactionMode,
              options: [
                { value: 'pointer', label: 'pointer — 自家折叠（默认）' },
                { value: 'host', label: 'host — 交给宿主 compaction' },
                { value: 'off', label: 'off — 完全不折' },
              ],
              onChange: (value) => edit('context.compactionMode', value),
              disabled,
            }),
            h(Field, {
              label: '单个工具结果折叠阈值（context.liveCompact.toolResultChars）',
              hint: '字符数。超过它的 tool/result 会在下一个请求边界折成「头 + 尾 + 指针」，不必等压力；0 = 只用 thresholdChars（200k）。默认 8000。',
              value: draft.context.liveCompactToolResultChars,
              min: 0,
              max: 200000,
              step: 1000,
              onChange: (value) => edit('context.liveCompactToolResultChars', value),
              disabled,
            }),
            h(Field, {
              label: '最近几轮工具输出保持原样（context.liveCompact.protectTurns）',
              hint: '默认 2：模型刚执行完的工具输出必须完整可见，否则等于“刚拿到就失忆”。0 = 连当前轮也折。',
              value: draft.context.liveCompactProtectTurns,
              min: 0,
              max: 10,
              step: 1,
              onChange: (value) => edit('context.liveCompactProtectTurns', value),
              disabled,
            }),
            h(Toggle, {
              label: '允许折叠助手消息（context.smartPrune.includeAssistant）',
              hint: '默认关。开启后 assistant/message 也参与折叠（只改 content、不带 sourceEventSeqs）；长会话可折份额从约 59% 升到约 96%。',
              checked: draft.context.smartPruneIncludeAssistant,
              onChange: (value) => edit('context.smartPruneIncludeAssistant', value),
              disabled,
            }),
            h(Select, {
              label: '交接之后怎么继续（handoff.mode）',
              hint: 'new-session（默认）：写交接标记、提示新建对话续接；relay：摘要落库后把「交接骨架」注入当前会话，不换会话（实验性，先小范围验证）。',
              value: draft.handoff.mode,
              options: [
                { value: 'new-session', label: 'new-session — 新建对话续接（默认）' },
                { value: 'relay', label: 'relay — 本会话内继续（实验性）' },
              ],
              onChange: (value) => edit('handoff.mode', value),
              disabled,
            }),
            h(Field, {
              label: '请求路径最多等待交接（handoff.requestBudgetMs）',              hint: '毫秒。超时即放行请求，蒸馏在后台继续；这是「不回话」的直接解药，调大等于让它更久地卡住这一轮。',
              value: draft.handoff.requestBudgetMs,
              min: 300,
              max: 5000,
              step: 100,
              onChange: (value) => edit('handoff.requestBudgetMs', value),
              disabled,
            }),
            h(Field, {
              label: '两次交接的最小间隔（handoff.minIntervalMs）',
              hint: '毫秒，0 = 不限制（默认）。真正防重复的是「压力再涨 5 个百分点」，这里只是可选的硬地板。',
              value: draft.handoff.minIntervalMs,
              min: 0,
              max: 600000,
              step: 1000,
              onChange: (value) => edit('handoff.minIntervalMs', value),
              disabled,
            }),
            h(Field, {
              label: '超窗时的交接预算（handoff.failFastBudgetMs）',
              hint: '请求已经确定放不下时的等待上限（100–5000ms）。越短越早报错。',
              value: draft.handoff.failFastBudgetMs,
              min: 100,
              max: 5000,
              step: 100,
              onChange: (value) => edit('handoff.failFastBudgetMs', value),
              disabled,
            }),
          ),
        ];
      }

      /**
       * v1.7.2 settings refactor: the "留存与归档" group body. Moved verbatim out of
       * MemorySettings; every name it used is destructured from the shared bag, so not a
       * single character inside the JSX had to change.
       */
      function SettingsRetentionGroup(bag) {
        const { activeSpace, state, configState, serverConfig, shellState, draft, status, saving, settingsMode, simpleMode, escapeStatus, escapeBusy, statsPayload, sessionPanel, reportedSpace, displayedSpace, edit, disabled, resetHandoffState } = bag;
        return [
          h(
            Section,
            {
              title: '原始回合留存（raw）',
              hint: '只做取证，不参与索引；高价值/代码/报错/工具输出才会留，且有日/总量/保留期上限。',
            },
            h(Select, {
              label: 'raw.mode',
              hint: 'salience：只留高价值轮次；all：全留（仍受上限）；off：关闭 deep_raw。',
              value: draft.rawMode,
              options: [
                { value: 'salience', label: 'salience — 只留高价值（默认）' },
                { value: 'all', label: 'all — 全量（受预算限制）' },
                { value: 'off', label: 'off — 不留 raw' },
              ],
              onChange: (value) => edit('rawMode', value),
              disabled,
            }),
            simpleMode
              ? null
              : h(Field, {
                  label: 'raw 最小显著度',
                  value: draft.rawMinSalience,
                  min: 0,
                  max: 1,
                  step: 0.05,
                  onChange: (value) => edit('rawMinSalience', value),
                  disabled,
                }),
            h(Field, {
              label: 'raw 总量上限（MB）',
              value: draft.rawMaxTotalMb,
              min: 16,
              max: 4096,
              step: 16,
              suffix: 'MB',
              onChange: (value) => edit('rawMaxTotalMb', value),
              disabled,
            }),
            simpleMode
              ? null
              : h(Field, {
                  label: 'raw 保留期（天）',
                  value: draft.rawRetentionDays,
                  min: 1,
                  max: 365,
                  step: 1,
                  suffix: '天',
                  onChange: (value) => edit('rawRetentionDays', value),
                  disabled,
                }),
            simpleMode
              ? null
              : h(Field, {
                  label: '冷压缩阈值（raw.archiveAfterDays，天）',
                  hint: '超过该天数的日分片会被按月合并为 .jsonl.gz（默认 7，必须小于保留期）。只有近 30 天零访问、且不含 pinned / status:handoff / 高频标签的分片才会被压缩；deep_raw 仍可流式读取。',
                  value: draft.rawArchiveAfterDays,
                  min: 1,
                  max: 3650,
                  step: 1,
                  suffix: '天',
                  onChange: (value) => edit('rawArchiveAfterDays', value),
                  disabled,
                }),
            h(Select, {
              label: '冷压缩引擎（raw.compressionEngine）',
              hint:
                (statsPayload && statsPayload.capabilities && statsPayload.capabilities.compression
                  ? `当前运行时 Node ${statsPayload.capabilities.compression.node}：brotli ${statsPayload.capabilities.compression.brotli ? '可用' : '不可用'}，gzip ${statsPayload.capabilities.compression.gzip ? '可用' : '不可用'}，zstd ${statsPayload.capabilities.compression.zstd ? '可用' : '不可用'}。`
                  : '') +
                '全部为 Node 内置编解码器（无需下载或安装外部包）。Brotli 11 级为冷数据默认的极限压缩；Gzip/Zstd 仍可选。历史归档保持原格式，三种格式都可流式读取。',
              value: draft.rawCompressionEngine,
              options: [
                { value: 'brotli', label: 'Brotli 11 级（Node 内置，默认，压缩率最高）' },
                { value: 'gzip', label: 'Gzip（Node 内置，兼容性最好）' },
                { value: 'zstd', label: 'Zstd（Node 内置，解压更快）' },
              ],
              onChange: (value) => edit('rawCompressionEngine', value),
              disabled,
            }),
            simpleMode
              ? null
              : h(
                  'div',
                  { style: { display: 'flex', gap: 'var(--mem-4)', alignItems: 'center', flexWrap: 'wrap', margin: '4px 0 10px' } },
                  h(
                    'button',
                    {
                      type: 'button',
                      style: smallButtonStyle,
                      disabled,
                      onClick: () =>
                        edit(
                          'rawCompressionEngine',
                          draft.rawCompressionEngine === 'brotli' ? 'gzip' : 'brotli',
                        ),
                    },
                    draft.rawCompressionEngine === 'brotli' ? '切回 Gzip（兼容模式）' : '启用 Brotli 11 级（极限压缩）',
                  ),
                  h(
                    'span',
                    { style: bodyMutedStyle },
                    draft.rawCompressionEngine === 'brotli'
                      ? 'Brotli 11 级已选中：点击“保存全部”后，新归档使用 .jsonl.br。'
                      : '当前未使用极限压缩：点击“保存全部”后切换，下个月归档生效。',
                  ),
                ),
            simpleMode
              ? null
              : h(Field, {
                  label: 'deep_raw 扫描回合上限（raw.maxScanTurns）',
                  hint: 'deep_raw 从最新记录倒序最多扫描的回合数（默认 5000，下次 deep_raw 即生效）。调大可回溯更久但更慢；超出上限会 truncated=true 并在 notes 说明。',
                  value: draft.rawMaxScanTurns,
                  min: 500,
                  max: 50000,
                  step: 500,
                  onChange: (value) => edit('rawMaxScanTurns', value),
                  disabled,
                }),
          ),
          h(
            Section,
            {
              title: '标签树（L1.5 幽灵宽限）',
              hint: '层级标签的生死节奏：root 永生、leaf 引用归零即死、mid 在宽限期内变"幽灵"（recall 只给元数据、引导 deep_raw），过期未复活才消亡。四个值都在下一次维护生效。',
              hidden: simpleMode,
            },
            h(Select, {
              label: '标签层级解析（tagTree.hierarchy）',
              hint: 'slash（默认）：只有 a/b/c 这类斜杠标签会拆出 mid；namespace:name（如 project:dsh）保持为扁平 root。slash+colon：同时把命名空间冒号读成两级，mid 层才会长出来。',
              value: draft.tagTree.hierarchy,
              options: [
                { value: 'slash', label: 'slash — 只认斜杠（默认）' },
                { value: 'slash+colon', label: 'slash+colon — 冒号也当层级' },
              ],
              onChange: (value) => edit('tagTree.hierarchy', value),
              disabled,
            }),
            // v1.11.18 (P8.2 逐组迁移): the four L1.5 knobs are schema-driven now.
            ...SchemaNumberFields({
              bag,
              paths: [
                'tagTree.midHalfLifeMultiplier',
                'tagTree.midGracePeriodDays',
                'tagTree.pruneBatchSize',
                'tagTree.leafDecayFloor',
              ],
            }),
          ),
          h(
            Section,
            { title: '老化与活跃集合', hint: '这两个值同时是策略参数：写入 config 即进入 policy，下一次维护生效。', hidden: simpleMode },
            h(Field, {
              label: '记忆半衰期（decay.halfLifeDays）',
              hint: '默认 30 天。调大能记住更久。',
              value: draft.decayHalfLifeDays,
              min: 7,
              max: 365,
              step: 1,
              suffix: '天',
              onChange: (value) => edit('decayHalfLifeDays', value),
              disabled,
            }),
            h(Field, {
              label: '活跃标签上限（activeSet.cap）',
              hint: '默认 200。多项目并行可调至 500（下次维护生效）。',
              value: draft.activeSetCap,
              min: 100,
              max: 1000,
              step: 50,
              onChange: (value) => edit('activeSetCap', value),
              disabled,
            }),
          ),
          h(
            Section,
            { title: '存储与图谱', hint: '存储预算只影响左上角环形图的阈值，不会删除任何数据。', hidden: simpleMode },
            h(Field, {
              label: '存储预算上限（MB）',
              hint: '普通用户 50MB；重度用户可调至 200MB+。软上限：超限只在环形图标红，不删档。',
              value: draft.storageBudgetMb,
              min: 10,
              max: 1000,
              step: 10,
              suffix: 'MB',
              onChange: (value) => edit('storageBudgetMb', value),
              disabled,
            }),
            // v1.11.21: duplicate graphMaxEdges control removed — the graph group owns it.
          ),
          h(
            Section,
            { title: '删除与复习', hint: '两阶段删除先挂起，宽限期内 restore 可取消；复习排期由引擎推进。', hidden: simpleMode },
            h(Field, {
              label: '删除宽限期（小时）',
              hint: '0 = 立即执行（旧行为）；默认 24 小时。',
              value: draft.deleteGraceHours,
              min: 0,
              max: 168,
              step: 1,
              suffix: '小时',
              onChange: (value) => edit('deleteGraceHours', value),
              disabled,
            }),
            h(Toggle, {
              label: '启用间隔重复复习（1,2,4,7,15,30 天）',
              hint: 'reinforce 会让事件进入下一档；到期项由 maintain 汇总到 memory_admin action=reviews。',
              checked: draft.reviewEnabled,
              onChange: (value) => edit('reviewEnabled', value),
              disabled,
            }),
          ),
        ];
      }

      /**
       * v1.7.2 settings refactor: the "空间与存储" group body. Moved verbatim out of
       * MemorySettings; every name it used is destructured from the shared bag, so not a
       * single character inside the JSX had to change.
       */
      function SettingsSpaceGroup(bag) {
        const { activeSpace, state, configState, serverConfig, shellState, draft, status, saving, settingsMode, simpleMode, escapeStatus, escapeBusy, statsPayload, sessionPanel, reportedSpace, displayedSpace, edit, disabled, resetHandoffState } = bag;
        return [
          h(
            Section,
            {
              title: '空间与会话交接（纯物理层）',
              hint: '空间切换在面板顶部 SpaceSelector（全局，本页也会跟随）；本区只调路由相关开关与会话窗口记账。业务记忆迁移走面板勾选 + 移动到…（二次授权）。',
              hidden: simpleMode,
            },
            // The same status bar as the panel, fed by the stats payload's
            // panel.session — the operator sees the handoff countdown while tuning
            // the threshold that produces it.
            h(
              'div',
              {
                style: {
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                  fontSize: 'var(--mem-fs-sm)',
                  color: palette.muted,
                  marginBottom: 6,
                  fontVariantNumeric: 'tabular-nums',
                },
              },
              statusBarText(sessionPanel),
            ),
            h('div', { style: { ...labelStyle, marginBottom: 4 } }, `当前空间：${displayedSpace}`),
            // v1.5.4 ESCAPE HATCH: the recovery path for a stuck handoff. Only
            // state/ is rewritten (baseline + in-flight guard + marker); memories
            // are never touched, so it is always safe to click.
            // v1.10.39：默认收进 DangerZone，展开后才出现按钮。
            h(DangerZone, null,
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 'var(--mem-4)', flexWrap: 'wrap', margin: '2px 0 8px' } },
              h(
                'button',
                { type: 'button', onClick: resetHandoffState, disabled: escapeBusy, style: smallButtonStyle },
                escapeBusy ? '重置中…' : '强制重置交接状态（逃生舱）',
              ),
              h(
                'span',
                { style: bodyMutedStyle },
                '当交接卡死/无法开新会话时使用：清零会话 token 基线、释放 in-flight 锁并消费 handoff.json，不删除任何记忆。',
              ),
              escapeStatus
                ? h(
                    'span',
                    { style: { fontSize: 'var(--mem-fs-sm)', color: escapeStatus.tone === 'error' ? palette.danger : palette.accent } },
                    escapeStatus.text,
                  )
                : null,
            ),
            ),
            h(Toggle, {
              label: '强制用户授权（context.requireExplicitConsentForTransfer）',
              hint: '默认开启：AI 直接调用迁移工具会被引擎拦截并返回 MEM_E_REQUIRE_USER_CONSENT；只有你（人类）在面板里手动点选才放行。除非明确知道风险，不要关闭。',
              checked: draft.context.requireExplicitConsentForTransfer,
              onChange: (value) => edit('context.requireExplicitConsentForTransfer', value),
              disabled,
            }),
            h(Toggle, {
              label: '空间软跟随（context.autoSpaceFollow）',
              hint: '开启后跨空间操作完成，UI 自动切换到目标空间',
              checked: draft.context.autoSpaceFollow,
              onChange: (value) => edit('context.autoSpaceFollow', value),
              disabled,
            }),
            h(Toggle, {
              label: '自动交接（context.autoRolloverEnabled）',
              hint: '达到触发比例时提炼末尾摘要存为 L1.5 并设置交接标记；关闭则在 95% 时强制驱逐',
              checked: draft.context.autoRolloverEnabled,
              onChange: (value) => edit('context.autoRolloverEnabled', value),
              disabled,
            }),
            h(Toggle, {
              label: '上下文总结注入（context.coldStartInjectSummary）',
              hint: '开启后，新对话将自动载入之前的记忆摘要（交接摘要优先，其次 L3 语义），让 AI 无缝接续；想彻底空白开局可关闭。',
              checked: draft.context.coldStartInjectSummary,
              onChange: (value) => edit('context.coldStartInjectSummary', value),
              disabled,
            }),
            h(Toggle, {
              label: '前几轮原话注入（context.coldStartInjectRecentTurns）',
              hint: '开启后，新对话会带上交接时刻最后 5 轮原话（推荐：只有摘要会让 AI 接不上具体语境）；这会增加初始 Token 消耗。',
              checked: draft.context.coldStartInjectRecentTurns,
              onChange: (value) => edit('context.coldStartInjectRecentTurns', value),
              disabled,
            }),
            // v1.11.17 (P8.2): schema-driven control.
            ...SchemaNumberFields({ bag, paths: ['context.autoRolloverThreshold'] }),
            // v1.11.21 (P8.2 收口): schema-driven.
            ...SchemaNumberFields({ bag, paths: ['context.nativeTokenLimit'] }),
            h(Slider, {
              label: '单标签索引上限（index.maxPostingsPerTag）',
              hint: '每个标签最多保留的最新且显著度最高的指针数，默认 500；超出部分只移出内存索引，JSONL 完整保留',
              value: draft.index.maxPostingsPerTag,
              min: 1,
              max: 100000,
              step: 1,
              onChange: (value) => edit('index.maxPostingsPerTag', value),
              disabled,
            }),
            // UI_TASK_1/3: manual event_ids + target_space_id inputs are REMOVED.
            // Business-data transfer exists only in the panel checkbox flow
            // (勾选记忆 → 移动到… → 二次显式授权).
            h(
              'div',
              { style: bodyMutedStyle },
              '业务记忆的跨空间迁移请到「面板 → 勾选记忆 → 移动到…」完成：目标空间由空间选择器提供，且需要二次显式授权（requireExplicitConsentForTransfer）。此处不再提供 event_ids / target_space_id 手动输入。',
            ),
          ),
          // UI_TASK_1: physical dataDir migration is a SYSTEM-LEVEL tool, fully
          // decoupled from business-data transfer (no event ids, no spaces here).
          h(StorageMigratorUI, { config: serverConfig, disabled }),
        ];
      }


      /**
       * v1.10.39（设置页 P1）——「高级与危险」折叠区。
       *
       * 逃生舱（强制重置交接）一改就动会话状态基线，不该和常调项平铺在一屏里；
       * 默认收起，展开时保留原有按钮与说明（不改变任何行为）。
       */
      function DangerZone(props) {
        const [open, setOpen] = React.useState(false);
        return h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 'var(--mem-4)' } },
          h(
            'button',
            {
              type: 'button',
              onClick: () => setOpen((value) => !value),
              'aria-expanded': open,
              style: { ...smallButtonStyle, textAlign: 'left', width: '100%' },
            },
            `${open ? '▾' : '▸'} 高级与危险（默认收起）`,
          ),
          open
            ? props.children
            : h('div', { style: bodyMutedStyle }, '展开后可强制重置交接状态（逃生舱）。只重置 state/ 下的基线、in-flight 锁与 handoff 标记，不删除任何记忆。'),
        );
      }

      /**
       * v1.7.2: the rail. Sticky, narrow, and always the same five (four in 简洁模式) items:
       * a settings page people visit twice a year is not the place for a menu that shrinks
       * and grows with capability flags.
       */
      function SettingsNav({ items, activeId, onPick, height }) {
        return h(
          'div',
          {
            // v1.10.39（设置页 P2）：窄容器里这条导轨变成横向 chip 条（见容器查询）。
            className: 'mem-settings-nav',
            style: {
              // v1.7.2 (fixed): the rail owns its own scrollbar and stretches to the shell
              // height, so it stays put while the cards scroll in the sibling pane.
              // `position: sticky` cannot work here: the Host shell's overflow wrapper is not
              // the scroller, and a sticky child of a non-scrolling overflow ancestor simply
              // scrolls away with the content.
              // v1.14.5 (rework): the rail is a natural-height sticky column — nav list
              // and save block are glued together (no gap, no spacer) and both stay put
              // while the settings cards scroll in the dialog's scroll container.
              width: '100%',
              display: 'flex',
              flexDirection: 'column',
              gap: 'var(--mem-1)',
              paddingRight: 4,
            },
          },
          h(
            'div',
            { style: { fontSize: 'var(--mem-fs-caption)', fontWeight: 600, color: palette.muted, letterSpacing: 0.4, padding: '2px 8px 6px' } },
            '设置分组',
          ),
          ...items.map((item) =>
            h(
              'button',
              {
                key: item.id,
                type: 'button',
                onClick: () => onPick(item.id),
                title: item.hint,
                style: {
                  textAlign: 'left',
                  padding: '7px 9px',
                  borderRadius: 'var(--mem-r-md)',
                  border: `1px solid ${item.id === activeId ? palette.accent : 'transparent'}`,
                  background: item.id === activeId ? 'rgba(79,140,255,0.12)' : 'transparent',
                  color: item.id === activeId ? palette.accent : palette.text,
                  fontSize: 'var(--mem-fs-sm)',
                  fontWeight: item.id === activeId ? 600 : 400,
                  cursor: 'pointer',
                  lineHeight: 1.3,
                },
              },
              item.label,
            ),
          ),
        );
      }

      /**
       * v1.7.2: one rail target. The header carries the group's promise ("what lives here"),
       * because 17 cards in one column gave no way to tell 检索 from 调度 at a glance.
       */
      function SettingsGroup({ groupId, label, hint, groupRefs, children, query = '' }) {
        // v1.10.37（设置页 P0）——搜索过滤：组头命中就整组显示；否则按控件过滤，
        // 一个都不命中的组直接不渲染（留给“没有匹配”的空态）。
        const list = Array.isArray(children) ? children : [children];
        const q = String(query || '').trim().toLowerCase();
        const headerMatch = !q || [label, hint].filter(Boolean).join(' ').toLowerCase().includes(q);
        const shown = !q || headerMatch ? list : list.filter((child) => settingMatches(child, q));
        if (q && !headerMatch && shown.length === 0) return null;
        return h(
          'div',
          {
            ref: (node) => {
              if (node && node.dataset) node.dataset.groupId = groupId;
              if (groupRefs && groupRefs.current) groupRefs.current[groupId] = node;
            },
            'data-group-id': groupId,
            style: { display: 'flex', flexDirection: 'column', gap: 'var(--mem-5)', scrollMarginTop: 12 },
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'baseline', gap: 'var(--mem-4)', paddingTop: 2, borderTop: `1px solid ${palette.border}` } },
            h('div', { style: { fontSize: 'var(--mem-fs-body)', fontWeight: 700 } }, label),
            hint ? h('div', { style: { fontSize: 'var(--mem-fs-caption)', color: palette.muted, flex: '1 1 auto', minWidth: 0 } }, hint) : null,
          ),
          ...shown,
        );
      }

      function MemorySettings() {
        const activeSpace = useActiveSpace();
        const state = useMemoryStats(activeSpace);
        const configState = useConfig({ pollMs: 15000 });
        // v1.11.15 (P8.2): the host's editable-key schema (null until it loads).
        const configSchema = useConfigSchema();
        const serverConfig = configState.config;
        const shellState = state.state;
        const [draft, setDraft] = React.useState(null);
        const [status, setStatus] = React.useState(null);
        const [saving, setSaving] = React.useState(false);
        // v1.6.3: 简洁模式 / 专业模式（纯客户端偏好，存 localStorage）。
        const [settingsMode, setSettingsMode] = React.useState(readSettingsMode);
        const simpleMode = settingsMode === 'simple';
        // v1.5.4 escape hatch: reset a wedged rollover/handoff state from the UI.
        const [escapeStatus, setEscapeStatus] = React.useState(null);
        const [escapeBusy, setEscapeBusy] = React.useState(false);

        // v1.7.2 settings refactor: which rail item is highlighted. The refs are how the
        // rail scrolls to a group without ids leaking into the DOM (and without a
        // document.querySelector that would break the moment two settings pages mount).
        const [activeGroup, setActiveGroup] = React.useState(SETTINGS_GROUPS[0].id);
        // v1.10.37（设置页 P0）——搜索框 + “未保存”基线。savedDraft 是上一次保存/加载的
        // 快照，draft 与它的叶级差异就是“几项没存”。
        const [settingsQuery, setSettingsQuery] = React.useState('');
        const [savedDraft, setSavedDraft] = React.useState(null);
        // v1.10.37：这两个副作用必须无条件执行（声明在任何条件 return 之前，React #310），
        // 所以用 ref 读取“最新的 save / disabled / dirtyCount”。
        const latestSaveRef = React.useRef(null);
        const latestDisabledRef = React.useRef(true);
        const latestDirtyRef = React.useRef(0);
        React.useEffect(() => {
          const onKey = (event) => {
            if (!(event.ctrlKey || event.metaKey)) return;
            if (String(event.key).toLowerCase() !== 's') return;
            event.preventDefault();
            if (!latestDisabledRef.current && typeof latestSaveRef.current === 'function') latestSaveRef.current();
          };
          window.addEventListener('keydown', onKey);
          return () => window.removeEventListener('keydown', onKey);
        }, []);
        React.useEffect(() => {
          const onBeforeUnload = (event) => {
            if (latestDirtyRef.current === 0) return;
            event.preventDefault();
            event.returnValue = '';
          };
          window.addEventListener('beforeunload', onBeforeUnload);
          return () => window.removeEventListener('beforeunload', onBeforeUnload);
        }, []);
        // v1.10.44（设置页 P2）：保存失败如果点名了字段，就滚到那个控件并闪一下。
        React.useEffect(() => {
          // v1.11.6（P9）：先把上一轮的字段级红字清干净——错误换了字段，旧红字必须消失。
          document.querySelectorAll('.mem-field-error').forEach((node) => node.remove());
          document.querySelectorAll('.mem-setting-invalid').forEach((node) => node.classList.remove('mem-setting-invalid'));
          if (!status || status.tone !== 'error' || !status.key) return undefined;
          try {
            const node = document.querySelector(`[data-setting-key="${String(status.key)}"]`);
            if (!node || typeof node.scrollIntoView !== 'function') return undefined;
            node.scrollIntoView({ behavior: 'smooth', block: 'center' });
            node.classList.add('mem-setting-hit', 'mem-setting-invalid');
            const line = document.createElement('div');
            line.className = 'mem-field-error';
            line.textContent = status.fieldMessage || status.text;
            node.appendChild(line);
            const timer = setTimeout(() => node.classList.remove('mem-setting-hit'), 2200);
            return () => {
              clearTimeout(timer);
              line.remove();
              node.classList.remove('mem-setting-invalid');
            };
          } catch {
            return undefined;
          }
        }, [status]);
        const groupRefs = React.useRef({});
        // v1.7.2 (fixed): the Host shell gives this page no scroll container of its own, so the
        // two panes are sized from the viewport: measure the shell's top edge once and hand the
        // rest of the visible height to the layout, which lets the cards pane scroll inside it
        // while the rail stays pinned.
        const settingsShellRef = React.useRef(null);
        const settingsContentRef = React.useRef(null);
        const [shellHeight, setShellHeight] = React.useState(null);
        React.useEffect(() => {
          const measure = () => {
            const node = settingsShellRef.current;
            if (!node || typeof node.getBoundingClientRect !== 'function') return;
            const top = node.getBoundingClientRect().top || 0;
            const viewport = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 900;
            setShellHeight(Math.max(320, Math.round(viewport - top - 24)));
          };
          measure();
          if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('resize', measure);
          return () => {
            if (typeof window !== 'undefined' && window.removeEventListener) window.removeEventListener('resize', measure);
          };
        }, []);
        React.useEffect(() => {
          if (!draft || typeof IntersectionObserver !== 'function') return undefined;
          const observer = new IntersectionObserver(
            (entries) => {
              const visible = entries.filter((entry) => entry.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio);
              const id = visible[0] && visible[0].target && visible[0].target.dataset ? visible[0].target.dataset.groupId : null;
              if (id) setActiveGroup((current) => (current === id ? current : id));
            },
            {
              // v1.7.2 (fixed): observe INSIDE the cards pane. A viewport-rooted observer never
              // fires once the pane owns its own scrollbar.
              root: settingsContentRef.current || null,
              rootMargin: '-8% 0px -70% 0px',
              threshold: [0.1, 0.35, 0.6],
            },
          );
          for (const node of Object.values(groupRefs.current)) {
            if (node) observer.observe(node);
          }
          return () => observer.disconnect();
        }, [draft, shellHeight]);


        React.useEffect(() => {
          if (serverConfig && draft === null) {
            const fresh = draftFromConfig(serverConfig);
            setDraft(fresh);
            setSavedDraft(fresh);
          }
        }, [serverConfig, draft]);

        if (shellState === 'failed') {
          return h(
            'div',
            { style: { padding: 16, display: 'flex', flexDirection: 'column', gap: 'var(--mem-5)' } },
            h(FailureBanner, { error: state.error || configState.error, attempts: state.attempts, gaveUp: state.gaveUp }),
          );
        }
        if (!serverConfig) return h('div', { style: { padding: 16 } }, h(PhaseCard, { payload: state.payload, error: configState.error, shellState }));
        if (!draft) return h('div', { style: { padding: 16, color: palette.muted } }, '读取配置…');

        // The settings page follows the SAME global selector as the panel: its
        // status bar and space line describe the selected space, not a hard-coded
        // default. Switching in the panel updates this slot through the bus.
        const statsPayload = state.payload;
        const sessionPanel = statsPayload && statsPayload.panel ? statsPayload.panel.session : null;
        const reportedSpace = statsPayload && statsPayload.panel && statsPayload.panel.spaces ? statsPayload.panel.spaces.current : null;
        const displayedSpace = activeSpace || reportedSpace || 'default';

        const edit = (path, value) => {
          setStatus(null);
          setDraft((prev) => {
            const next = {
              ...prev,
              context: { ...(prev.context || {}) },
              // index joins the shallow-clone list so an 'index.maxPostingsPerTag'
              // edit never mutates the previous draft object (the class of bug that
              // makes a cancelled edit silently stick around).
              index: { ...(prev.index || {}) },
              temp: { ...(prev.temp || {}) },
              tagTree: { ...(prev.tagTree || {}) },
              // v1.9.13: the handoff group must join the shallow-clone list, or a
              // cancelled edit mutates the previous draft in place.
              handoff: { ...(prev.handoff || {}) },
              ui: { ...(prev.ui || {}) },
              // tools.disabled is an ARRAY: clone it so a cancelled edit cannot
              // mutate the previous draft's array in place.
              tools: {
                ...(prev.tools || {}),
                disabled: Array.isArray(prev.tools && prev.tools.disabled) ? [...prev.tools.disabled] : [],
              },
              tagging: { ...(prev.tagging || {}) },
              features: { ...(prev.features || {}) },
              dream: { ...(prev.dream || {}) },
              l2Merge: { ...(prev.l2Merge || {}) },
            };
            if (path.indexOf('.') >= 0) {
              const [group, leaf] = path.split('.');
              next[group] = { ...(next[group] || {}), [leaf]: value };
            } else {
              next[path] = value;
            }
            return next;
          });
        };

        /** Client pre-check mirrors the server ranges; the server stays the authority. */
        const validateDraft = () => {
          // v1.6.3 简洁模式：只校验可见项，隐藏项不提交也不阻止保存。
          const rules = simpleMode ? NUMBER_RULES.filter((rule) => SIMPLE_NUMBER_KEYS.includes(rule.key)) : NUMBER_RULES;
          for (const rule of rules) {
            const value = readPath(draft, rule.key);
            const number = Number(value);
            if (!Number.isFinite(number)) return `${rule.label} 必须是数字`;
            if (number < rule.min || number > rule.max) return `${rule.label} 必须在 ${rule.min} – ${rule.max} 之间（当前 ${number}）`;
          }
          if (!simpleMode && !String(draft.maintenanceCron || '').trim()) return 'Cron 表达式不能为空';
          // v1.10.38（设置页 P1）：跨字段阈值顺序。threshold ≥ hardStop 时那个阈值永远够不到，
          // 是真正的“死参数”——拦在保存前，并在字段旁实时显示顺序。
          const ordering = validateFoldOrdering({
            onceFoldAt: draft.context.smartPruneOnceFoldAt,
            threshold: draft.context.smartPruneThreshold,
            hardStopRatio: draft.context.smartPruneHardStop,
            autoRolloverThreshold: draft.context.autoRolloverThreshold,
          });
          if (ordering.errors.length > 0) return ordering.errors[0];
          return null;
        };

        const save = async () => {
          setStatus(null);
          const problem = validateDraft();
          if (problem) {
            setStatus({ tone: 'error', text: problem });
            return;
          }
          setSaving(true);
          // NOTE: dataDir is NOT part of this save. Physical storage migration
          // (A/B copy, state=migrating, old dir kept as backup) lives in the
          // separate system-level StorageMigratorUI and is submitted on its own.

          // v1.11.16 (P8.2 third slice): send only the keys the user actually changed.
          // The full-patch POST used to re-assert every field on save; a stale client could
          // therefore overwrite a value it never touched (the 90/7 retention bug class).
          const desiredPatch = buildPatch(draft);
          const basePatch = savedDraft ? buildPatch(savedDraft) : null;
          const patch = basePatch ? diffPatch(desiredPatch, basePatch) : desiredPatch;
          // v1.6.3: 简洁模式只提交可见键，隐藏项在文件里保持原值（不重置为默认值）。
          const payloadPatch = simpleMode
            ? Object.fromEntries(Object.entries(patch).filter(([key]) => SIMPLE_PATCH_KEYS.includes(key)))
            : patch;
          // Nothing changed: do not POST an empty patch (it would still rewrite the file).
          if (Object.keys(payloadPatch).length === 0) {
            setSaving(false);
            setStatus({ tone: 'ok', text: '没有需要保存的改动' });
            return;
          }
          // v1.11.15 (P8.2): refuse BEFORE the POST when the client renders a key the host
          // does not publish. Naming it here is the difference between "server 400" and
          // "this build and this host disagree about `x`".
          const drift = unknownPatchKeys(payloadPatch, configSchema);
          if (drift.length > 0) {
            setSaving(false);
            setStatus({
              tone: 'error',
              text: `配置面漂移：宿主不认识 ${drift.slice(0, 3).join('、')}${drift.length > 3 ? ` 等 ${drift.length} 个键` : ''}；请刷新或重启 DSH 后再保存`,
              key: drift[0],
              fieldMessage: `宿主不认识该配置键：${drift[0]}`,
            });
            return;
          }
          try {
            const { body } = await getJson(API.config, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ patch: payloadPatch }),
            });
            if (body && body.ok === true) {
              const fresh = draftFromConfig(body.config);
              setDraft(fresh);
              setSavedDraft(fresh);
              setStatus({ tone: body.persisted ? 'ok' : 'warn', text: body.persisted ? '已保存并生效' : `已生效（未持久化）：${body.note || ''}` });
              // The panel listens for this: it refetches stats + graph right away
              // instead of waiting for the next 3s poll.
              announce('config-changed');
            } else {
              const error = (body && body.error) || {};
      setStatus({ tone: 'error', text: `${error.code || 'MEM_E_UNKNOWN'}: ${error.message || '保存失败'}${error.key ? `（字段 ${error.key}）` : ''}`, key: error.key ?? null, fieldMessage: error.message || '保存失败' });
            }
          } catch (error) {
            setStatus({ tone: 'error', text: String((error && error.message) || error) });
          } finally {
            setSaving(false);
          }
        };

        const disabled = saving || shellState !== 'ready';

        // v1.10.37（设置页 P0）——未保存计数与“放弃改动”。副作用（Ctrl+S / beforeunload）
        // 必须声明在任何条件 return 之前（React #310），所以它们在上面用 ref 读最新的
        // save/disabled，这里只同步 ref 与计算差分。
        latestSaveRef.current = save;
        latestDisabledRef.current = disabled;
        const dirtyCount = draft && savedDraft ? countDraftChanges(draft, savedDraft) : 0;
        latestDirtyRef.current = dirtyCount;
        // v1.10.38（设置页 P1）：阈值顺序的实时判定，既显示在字段旁，也拦在 validateDraft 里。
        const foldOrder = validateFoldOrdering({
          onceFoldAt: draft.context.smartPruneOnceFoldAt,
          threshold: draft.context.smartPruneThreshold,
          hardStopRatio: draft.context.smartPruneHardStop,
          autoRolloverThreshold: draft.context.autoRolloverThreshold,
        });
        const discardChanges = () => {
          if (!savedDraft) return;
          setDraft(savedDraft);
          setStatus(null);
        };

        // Escape hatch handler: clear session baseline + in-flight guard + marker.
        // It never deletes memories; if it fails the panel reports the code plainly.
        const resetHandoffState = async () => {
          setEscapeBusy(true);
          setEscapeStatus(null);
          try {
            const { status: httpStatus, body } = await getJson(API.sessionReset, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ reason: 'ui_escape_hatch' }),
            });
            if (body && body.ok === true) {
              setEscapeStatus({ tone: 'ok', text: '已重置交接状态：会话基线清零、handoff 标记已消费' });
              announce('config-changed');
            } else {
              const error = (body && body.error) || {};
              setEscapeStatus({ tone: 'error', text: `重置失败：${error.code || 'MEM_E_UNKNOWN'} ${error.message || `HTTP ${httpStatus}`}` });
            }
          } catch (error) {
            setEscapeStatus({ tone: 'error', text: `重置失败：${(error && error.message) || error}` });
          } finally {
            setEscapeBusy(false);
          }
        };

        // 简洁模式 hides groups wholesale: a rail item with nothing visible under it would
        // be a dead link, so the filter and the render read the SAME flag.
        const SIMPLE_NAV = [
          { id: 'simple-what', label: '它记什么', hint: '自动记录 · 自动整理' },
          { id: 'simple-howmany', label: '记多少', hint: '用档位选，不写数字' },
          { id: 'simple-use', label: '怎么用', hint: '主动回忆 · 快速收录' },
        ];
        const settingsNavItems = simpleMode ? SIMPLE_NAV : SETTINGS_GROUPS.filter((group) => group.visibleInSimple);
        const pickGroup = (id) => {
          setActiveGroup(id);
          const node = groupRefs.current[id];
          if (node && typeof node.scrollIntoView === 'function') node.scrollIntoView({ behavior: 'smooth', block: 'start' });
        };
        // One bag instead of 20 positional props: the group bodies were moved verbatim out
        // of this function, so they still read `draft` / `edit` / `disabled` from here.
        const settingsBag = {
          activeSpace,
          state,
          configState,
          serverConfig,
          shellState,
          draft,
          status,
          saving,
          settingsMode,
          simpleMode,
          escapeStatus,
          escapeBusy,
          statsPayload,
          sessionPanel,
          reportedSpace,
          displayedSpace,
          edit,
          disabled,
          resetHandoffState,
          // v1.11.11: SettingsIngestGroup renders the fold-order line; the bag must carry it
          // (it was read as a bare identifier and threw "foldOrder is not defined").
          foldOrder,
          // v1.11.20: SettingsIngestGroup (and every other group) renders schema-driven
          // controls; without this the bag carries no schema and those controls silently
          // render nothing (the empty "L2.5 趋势隔离" section of 2026-12-07).
          configSchema,
        };

      const settingsGroupNodes = simpleMode
        ? [
            h(
              SettingsGroup,
              { groupId: 'simple-what', label: '它记什么', hint: '自动记录 · 自动整理', groupRefs, query: settingsQuery },
              ...SettingsSimpleWhatGroup(settingsBag),
            ),
            h(
              SettingsGroup,
              { groupId: 'simple-howmany', label: '记多少', hint: '用档位选，不写数字', groupRefs, query: settingsQuery },
              ...SettingsSimpleHowManyGroup(settingsBag),
            ),
            h(
              SettingsGroup,
              { groupId: 'simple-use', label: '怎么用', hint: '主动回忆 · 快速收录', groupRefs, query: settingsQuery },
              ...SettingsSimpleUseGroup(settingsBag),
            ),
          ]
        : [
              h(
                SettingsGroup,
                { groupId: 'identity', label: '身份与行为', hint: '人格锚点 · 空闲行为', groupRefs, query: settingsQuery },
                ...SettingsIdentityGroup(settingsBag),
              ),
              h(
                SettingsGroup,
                { groupId: 'context', label: '上下文与注入', hint: '窗口记账 · 注入形态 · 检索 · 调度', groupRefs, query: settingsQuery },
                ...SettingsContextGroup(settingsBag),
              ),
              h(
                SettingsGroup,
                { groupId: 'ingest', label: '摄入与蒸馏', hint: '打标 · 工具裁剪 · 能力开关 · Dream / L2 合并 / L2.5', groupRefs, query: settingsQuery },
                ...SettingsIngestGroup(settingsBag),
              ),
              h(
                SettingsGroup,
                { groupId: 'retention', label: '留存与归档', hint: 'raw 冷热分层 · 标签树 · 老化 · 存储图谱 · 删除复习', groupRefs, query: settingsQuery },
                ...SettingsRetentionGroup(settingsBag),
              ),
              h(
                SettingsGroup,
                { groupId: 'graph', label: '图谱与光效', hint: '节点上限 · recall 光效 · 预设色 · 画布底色 · 活动持久化', groupRefs, query: settingsQuery },
                ...SettingsGraphGroup(settingsBag),
              ),
              h(
                SettingsGroup,
                { groupId: 'space', label: '空间与存储', hint: '多空间路由 · 会话交接 · 数据目录迁移', groupRefs, query: settingsQuery },
                ...SettingsSpaceGroup(settingsBag),
              ),
          ];

        return h(
          'div',
          { style: { padding: 16, display: 'flex', flexDirection: 'column', gap: 'var(--mem-5)', maxWidth: 980 } },
h('div', { style: { fontSize: 'var(--mem-fs-title)', fontWeight: 600 } }, '海马体记忆'),
h('div', { style: labelStyle }, simpleMode ? '选好之后点左边的「保存全部」；不知道选什么就保持默认。' : '保存后立即作用于运行时（fail-fast 校验，越界会被拒绝），并在可持久化时写回 Loader 配置。'),
          // v1.9.12: 「现在是什么状态」 before 「改什么」. Every field below is READ-ONLY and
          // comes from the same /stats payload the panel uses, so the two surfaces cannot
          // disagree. The four facts that were invisible during the 2026-12-01 incident
          // (工作模式 / 交接 / 折叠归属 / 命令可用性) are now on screen.
          // v1.15.0: the technical status card is expert-only; novices get the plain values.
          simpleMode
            ? null
            : (() => {
            const panel = statsPayload && statsPayload.panel ? statsPayload.panel : null;
            const session = panel && panel.session ? panel.session : null;
            const global = panel && panel.global ? panel.global : null;
            const own = panel && panel.ownership ? panel.ownership : null;
            const commands = panel && panel.commands ? panel.commands : null;
            const phaseText = state.state === 'ready' ? '就绪' : String(state.state || '未知');
            const pct = session && Number.isFinite(session.ratio) ? `${Math.round(session.ratio * 100)}%` : '—';
            const handoffText = !session
              ? '未知'
              : session.handoffActive
                ? '已交接：建议新建对话续接'
                : session.handoffState === 'consumed'
                  ? '已消费（当前会话可继续）'
                  : '无';
            const foldText = !own ? '未知' : own.smartPrune === 'on' ? '由海马体折叠' : `已让出（${own.reason}）`;
            const cmdText = !commands ? '未知' : commands.available ? '可用' : '不可用：/memory 会失效';
            const row = (label, value, tone) =>
              h(
                'div',
                { style: { display: 'flex', gap: 'var(--mem-5)', alignItems: 'baseline', fontSize: 'var(--mem-fs-sm)', lineHeight: '20px' } },
                h('span', { style: { color: palette.muted, minWidth: 76 } }, label),
                h('span', { style: { color: tone || palette.text } }, value),
              );
            return h(
              'div',
              { style: { ...cardStyle, display: 'flex', flexDirection: 'column', gap: 'var(--mem-1)' } },
              h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 } },
                h('strong', { style: { fontSize: 'var(--mem-fs-body)' } }, '当前状态'),
                h('div', { style: { display: 'flex', gap: 'var(--mem-4)' } },
                  h('button', {
                    type: 'button',
                    style: smallButtonStyle,
                    onClick: () => announce('config-changed'),
                  }, '刷新状态'),
                ),
              ),
              row('引擎', `${phaseText}${global ? ` · ${fmtNumber(global.events)} 条事件 · ${fmtNumber(global.activeTags)} 个活跃标签` : ''}`),
              // v1.11.15 (P8.2): proof that the form is driven by the host's schema, not a
              // second hand-written list.
              row('配置面', configSchema ? `${configSchema.length} 个可编辑键（来自宿主 schema）` : 'schema 未载入（仍由服务端校验）'),
              row('上下文', session
                ? `已用 ${fmtNumber(session.tokens)} + 预留 ${fmtNumber(session.reservedTokens)} / 窗口 ${fmtNumber(session.nativeTokenLimit)}（${pct}）`
                : '未知'),
              row('交接', handoffText, session && session.handoffActive ? palette.warn : null),
              row('折叠归属', foldText, own && own.smartPrune !== 'on' ? palette.warn : null),
              row('命令', cmdText, commands && !commands.available ? palette.danger : null),
            );
          })(),
          // v1.6.3: 视图切换。简洁模式只显示四块，隐藏项不参与保存、文件里保持原值。
h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 'var(--mem-4)', flexWrap: 'wrap' } },
            h(
              'button',
              {
                type: 'button',
                style: {
                  ...smallButtonStyle,
                  ...(simpleMode
                    ? { borderColor: palette.accent, color: palette.accent, fontWeight: 600 }
                    : {}),
                },
                onClick: () => {
                  writeSettingsMode('simple');
                  setSettingsMode('simple');
                },
              },
              '简洁模式',
            ),
            h(
              'button',
              {
                type: 'button',
                style: {
                  ...smallButtonStyle,
                  ...(!simpleMode
                    ? { borderColor: palette.accent, color: palette.accent, fontWeight: 600 }
                    : {}),
                },
                onClick: () => {
                  writeSettingsMode('pro');
                  setSettingsMode('pro');
                },
              },
              '专业模式',
            ),
            h(
              'span',
              { style: bodyMutedStyle },
              simpleMode
                ? '只问三件事：它记什么、记多少、怎么用。不懂的保持默认即可；其余配置保持文件中的现有值，不会被改写。'
                : '显示全部配置项。',
            ),
          ),
          shellState !== 'ready'
            ? h(
                'div',
                {
                  style: {
                    padding: '8px 12px',
                    borderRadius: 'var(--mem-r-lg)',
                    border: `1px solid ${palette.warn}`,
                    color: palette.warn,
                    fontSize: 'var(--mem-fs-sm)',
                  },
                },
                `当前状态：${shellState}。可以查看配置，但写入要等记忆库就绪（写入会被 MEM_E_NOT_READY 拒绝，不会静默丢失）。`,
              )
            : null,
          status && status.tone === 'error'
            ? h(
                'div',
                {
                  style: {
                    padding: '10px 12px',
                    borderRadius: 'var(--mem-r-lg)',
                    border: `1px solid ${palette.danger}`,
                    background: 'rgba(217,83,79,0.12)',
                    color: palette.danger,
                    fontSize: 'var(--mem-fs-body)',
                  },
                },
                status.text,
              )
            : null,
          // v1.7.2 (fixed): grouped, two-pane layout. The rail and the cards each own their
          // scrollbar and both are sized from the measured viewport height — that is what makes
          // the rail follow the user instead of scrolling out of view with the cards.
          // v1.10.37（设置页 P0）：搜索 + 未保存计数 + 放弃改动。
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 'var(--mem-4)', flexWrap: 'wrap' } },
            h('input', {
              type: 'search',
              value: settingsQuery,
              placeholder: simpleMode ? '搜索设置项…' : '搜索设置项（名称 / 配置键 / 说明）…',
              'aria-label': '搜索设置项',
              onChange: (event) => setSettingsQuery(event.target.value),
              onKeyDown: (event) => {
                if (event.key === 'Escape') setSettingsQuery('');
              },
              style: {
                flex: '1 1 260px',
                minWidth: 0,
                padding: '5px 10px',
                borderRadius: 'var(--mem-r-md)',
                border: `1px solid ${palette.border}`,
                background: 'transparent',
                color: palette.text,
                fontSize: 'var(--mem-fs-body)',
              },
            }),
            settingsQuery ? h('span', { style: bodyMutedStyle }, `筛选：${settingsQuery}（Esc 清空）`) : null,
          ),
          h(
            'div',
            {
              ref: settingsShellRef,
              style: {
                display: 'flex',
                alignItems: 'flex-start',
                gap: 'var(--mem-6)',
              },
            },
            // v1.14.5: 目录 + 保存粘成一列，整列 sticky：卡片滚动时这一列留在视野里。
            h(
              'div',
              {
                className: 'mem-settings-rail',
                style: {
                  flex: '0 0 164px',
                  width: 164,
                  display: 'flex',
                  flexDirection: 'column',
                  alignSelf: 'flex-start',
                  position: 'sticky',
                  top: 0,
                  zIndex: 1,
                },
              },
              h(SettingsNav, { items: settingsNavItems, activeId: activeGroup, onPick: pickGroup, height: 0 }),
              h(
                'div',
                {
                  className: 'mem-settings-save',
                  style: {
                    flex: '0 0 auto',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 'var(--mem-2)',
                    padding: 'var(--mem-2) var(--mem-1)',
                    borderTop: `1px solid ${palette.border}`,
                  },
                },
                // 只在有未保存改动时显示计数；干净状态不占一行字。
                dirtyCount > 0
                  ? h(
                      'span',
                      { style: { fontSize: 'var(--mem-fs-sm)', color: palette.warn } },
                      `${dirtyCount} 项未保存 · Ctrl+S 保存`,
                    )
                  : null,
                h(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: 'var(--mem-2)', flexWrap: 'wrap' } },
                  h(
                    'button',
                    {
                      type: 'button',
                      onClick: save,
                      disabled: saving || !foldOrder.ok,
                      style: {
                        padding: '7px 18px',
                        borderRadius: 'var(--mem-r-md)',
                        border: `1px solid ${palette.accent}`,
                        background: saving ? 'transparent' : palette.accent,
                        color: '#fff',
                        cursor: saving ? 'default' : 'pointer',
                        fontSize: 'var(--mem-fs-body)',
                      },
                    },
                    saving ? '保存中…' : '保存全部',
                  ),
                  dirtyCount > 0 ? h('button', { type: 'button', onClick: discardChanges, style: smallButtonStyle }, '放弃改动') : null,
                ),
                status && status.tone !== 'error'
                  ? h('span', { style: { fontSize: 'var(--mem-fs-sm)', color: status.tone === 'warn' ? palette.warn : palette.accent } }, status.text)
                  : null,
              ),
            ),
            h(
              'div',
              {
                ref: settingsContentRef,
                style: {
                  flex: '1 1 460px',
                  minWidth: 0,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 'var(--mem-5)',
                  overflowY: 'auto',
                  overflowX: 'hidden',
                  paddingRight: 6,
                },
              },
              ...settingsGroupNodes,
              // v1.14.5: the save row moved into the directory column (see .mem-settings-save).
              // The very bottom of the settings content: the promise the engine can keep.
              h(
            'div',
            { style: { paddingTop: 10, borderTop: `1px solid ${palette.border}`, fontSize: 'var(--mem-fs-sm)', fontWeight: 600, color: palette.muted } },
            '本插件不能保证一个会话永生不死，只能保证人格不死。',
          ),

            ),
          ),
        );
      }
      /**
       * v1.6.3: the client-side "open a new conversation on handoff" controller is
       * GONE. A handoff happens mid-conversation and the host continues that same
       * conversation, so switching the visible session right after a handoff only
       * threw the user into a second empty conversation. The handoff marker is now
       * surfaced in the status bar, and the cold-start block is injected by the Host
       * half into whichever conversation the user opens next.
       */

      return {
        inject: ['slots'],
        // Exported for the bundle-contract tests: the pure retry decision is the
        // piece the P0 fix depends on, so it must be testable without a browser.
        retryPolicy: decideRetry,
        // v1.9.12: the icon is painted by the sidebar action and by the panel header, so
        // it is exported rather than fished out of a slot registration in tests.
        MemoryIcon,
        // Pure geometry for the history view: testable without a DOM.
        ghostGraphParts,
        // v1.7.4 graph geometry: layout world, force model, overlap separation and
        // view fitting are pure functions, so the tests assert real numbers.
        graphGeometry: { computeLayout, separateOverlaps, layoutWorld, fitView, computeRadius, graphBounds, glowColors, mixHex },
        // v1.10.37: pure settings-page helpers, exported so they are testable without a DOM.
        settingsTools: { countDraftChanges, settingMatches, validateFoldOrdering, settingKeyFromLabel, unknownPatchKeys, diffPatch, draftFromConfig, buildPatch },
        // v1.5.0 pure helpers. The panel/settings can only be exercised in a
        // browser, but these three carry every decision worth locking: the session
        // status line, query filtering (edge consistency) and soft space-follow.
        statusBarText,
        filterGraphByQuery,
        nextSpaceAfterTransfer,
        // v1.5.3 route-drift defences, exported so the bundle-contract tests can
        // lock them without a browser: capability handshake + human error mapper.
        spaceCreateAvailable,
        describeSpaceError,
        // v1.9.15 / v1.10.15: the handoff-continuation predicate, pure so it is
        // testable without a browser (a handoff marker that is days old must not
        // count). No component mounts it any more — the resume button was deleted.
        resumeWanted,
        apply(ctx) {
          let slots = null;
          try {
            slots = ctx && ctx.slots;
          } catch (error) {
            slots = null;
          }
          if (!slots || typeof slots.inject !== 'function' || typeof slots.register !== 'function') return;
          ensureMemUiStyles();

          const mount = (name, options, component, onInjected = null, surfaceOptions = undefined) => {
            try {
              slots.inject(name, () => {
                try {
                  if (typeof onInjected === 'function') {
                    try {
                      onInjected();
                    } catch (error) {
                      report(`inject hook ${name}`, error);
                    }
                  }
                  return slots.register({ name, ...options }, memSurface(component, surfaceOptions));
                } catch (error) {
                  report(`register ${name}`, error);
                  return undefined;
                }
              });
            } catch (error) {
              report(`inject ${name}`, error);
            }
          };

          // v1.9.22: BOTH halves go through `slots.inject`, exactly like
          // dsh-context and dsh-plugin-tool-management. v1.9.17 switched to a direct
          // `slots.register` because a `main` occupant came back `active:false`; that
          // reading was a symptom of the panel THROWING (#310), not of the inject
          // wrapper. A direct registration runs before the shell has instantiated the
          // factory that declares these seats, so on a cold boot the entries were
          // dropped entirely — the sidebar went back to a footer button. `inject`
          // defers until the seat exists, which is the whole point of the API.
          //
          // Every seat below was verified live through
          // `cordis_inspect_query(client, Slots, listSubTree)` — and the list is
          // pinned by `test/v1102.seats.test.js`, because a seat name is an open
          // string: a wrong one registers, renders nothing, and fails in silence.
          //
          //   sidebar.panellist  + main        the entry: an icon PAIRED with a main
          //                                    panel under the same id
          //   settings.section                the settings page
          // v1.11.11: the sidebar icon addresses the `main` panel; that is the only entry
          // and the only surface (no footer launcher, no overlay copy).
          mount('main', { key: MEMORY_PANEL_ID }, MemoryPanelHost, null, { box: true });
          mount('sidebar.panellist', { id: MEMORY_PANEL_ID, order: 60, label: '海马体记忆' }, MemoryPanelIcon);
          // v1.11.9: settings sits behind a boundary, so a render throw shows text instead
          // of an empty page (the live slot reported hippocampus-settings active:false).
          mount('settings.section', { id: 'hippocampus-settings', order: 25, label: '海马体记忆' }, MemorySettingsHost, null, { box: true });
        },
      };
    },
  });

  function report(where, error) {
    try {
      if (typeof console !== 'undefined' && console.error) console.error(`[hippocampus] ${where} failed:`, error);
    } catch (ignored) {
      // console itself unavailable — nothing left to do.
    }
  }
})();
