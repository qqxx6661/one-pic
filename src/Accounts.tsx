import { desktop } from './library'
import { useEffect, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, Folder, KeyRound, Plus, ShieldCheck, UserRound, X } from 'lucide-react'
import type { Choice, useFolders } from './Folders'
import { simulation } from './operations'
import { showcase } from './library'
import './accounts.css'

export type User = {
  id: string
  username: string
  role: 'admin' | 'reader'
  temporary: boolean
  paired: boolean
}
type Profile = { phase: 'setup' | 'claim' | 'migration' | 'login'; user: User | null }
type Grant = { mount: string; relative: string; token: string }
type Member = User & { grants: Grant[]; disabled: boolean; revision: number }
type Store = ReturnType<typeof useFolders>
async function api(path: string, data?: object) {
  if (showcase) {
    if (path === 'users') return simulation!.users(data)
    throw Error()
  }
  const r = await fetch(
    '/api/' + path,
    data
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }
      : undefined,
  )
  if (!r.ok) throw r.status
  return r.status === 204 ? undefined : r.json()
}
function changed() {
  if (typeof BroadcastChannel !== 'undefined') {
    const channel = new BroadcastChannel('onepic-account')
    channel.postMessage('refresh')
    channel.close()
  }
  location.reload()
}
const recoveryHelp = desktop ? (
  <p>
    在 Mac 菜单栏选择「One Pic → 获取管理员恢复码」，或在 Windows 开始菜单选择「One Pic -
    Recovery」获取一次性恢复码。10 分钟内有效。
  </p>
) : (
  <details className="recoverHelp">
    <summary>如何获取管理员恢复码？</summary>
    <p>在 NAS 的 One Pic 主容器终端执行以下命令。恢复码仅能使用一次，10 分钟后过期。</p>
    <code>node /app/server/recover.mjs</code>
  </details>
)
const minPasswordLength = 8
function NewPassword({ temporary = false }: { temporary?: boolean }) {
  return (
    <>
      <label>
        {temporary ? '初始密码' : '新密码'}
        <input
          required
          type="password"
          autoComplete="new-password"
          placeholder={`至少 ${minPasswordLength} 个字符`}
          name="password"
          minLength={minPasswordLength}
          maxLength={256}
          onInput={({ currentTarget: input }) => {
            const short = [...input.value.trim()].length < minPasswordLength
            input.setCustomValidity(short ? `至少输入 ${minPasswordLength} 个字符，首尾空格不计入长度。` : '')
          }}
        />
      </label>
      <label>
        确认密码
        <input
          required
          type="password"
          autoComplete="new-password"
          name="confirm"
          placeholder="再输入一次密码"
        />
      </label>
    </>
  )
}
function Identity() {
  return (
    <label>
      账号
      <input
        autoFocus
        required
        name="username"
        autoComplete="username"
        maxLength={48}
        spellCheck={false}
        autoCapitalize="none"
        placeholder="中文、字母、数字或 . _ -"
      />
    </label>
  )
}
function ChangePassword({ forced = false }: { forced?: boolean }) {
  const [error, fail] = useState('')
  const [saving, busy] = useState(false)
  return (
    <div className="accountFields">
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          const { current, password, confirm } = Object.fromEntries(new FormData(e.currentTarget))
          if (password !== confirm) return fail('两次输入的密码不一致。')
          if (password === current) return fail('请使用不同的新密码。')
          busy(true)
          try {
            await api('password', { current, password })
            changed()
          } catch (err) {
            fail(err === 429 ? '请稍后重试。' : '请检查当前密码和登录状态。')
            busy(false)
          }
        }}
      >
        {forced && (
          <>
            <h2>设置自己的密码</h2>
            <p>首次使用初始密码登录，请先更换密码。</p>
          </>
        )}
        <label>
          {forced ? '初始密码' : '当前密码'}
          <input type="password" name="current" required autoComplete="current-password" />
        </label>
        <NewPassword />
        {error && <p role="alert">{error}</p>}
        <button className="primary" disabled={saving}>
          保存新密码
        </button>
        <small>其他设备会退出登录。</small>
        {forced && <Logout />}
      </form>
    </div>
  )
}
function Logout() {
  const [error, set] = useState(false)
  return (
    <button
      type="button"
      className="soft"
      onClick={async () => {
        try {
          await api('logout', {})
          changed()
        } catch {
          set(true)
        }
      }}
    >
      {error ? '退出失败，请重试' : '退出登录'}
    </button>
  )
}
export function AccountGate({ children, brand }: { children: (u: User) => ReactNode; brand: ReactNode }) {
  const [profile, set] = useState<Profile>()
  const [way, choose] = useState<'password' | 'pair' | 'recover'>('password')
  const [saving, busy] = useState(false)
  const [error, fail] = useState('')
  useEffect(() => {
    if (showcase) return
    let stopped = false
    async function sync() {
      try {
        const data: Profile = await api('auth')
        if (stopped) return
        set((prev) => (prev && JSON.stringify(prev) === JSON.stringify(data) ? prev : data))
      } catch {
        if (!stopped) fail('无法连接图库，请刷新重试。')
      }
    }
    void sync()
    const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('onepic-account') : null
    if (channel) channel.onmessage = () => location.reload()
    window.addEventListener('focus', sync)
    window.addEventListener('pageshow', sync)
    return () => {
      stopped = true
      channel?.close()
      window.removeEventListener('focus', sync)
      window.removeEventListener('pageshow', sync)
    }
  }, [])
  if (!profile) return <div className="login">{error || '正在检查登录状态…'}</div>
  if (profile.user?.temporary)
    return (
      <div className="login">
        <ChangePassword forced />
      </div>
    )
  if (profile.user) return children(profile.user)
  const setup = profile.phase !== 'login'
  const recovery = !setup && way === 'recover'
  const pair = !setup && way === 'pair'
  const localSetup = desktop && profile.phase === 'setup'
  const migrate = profile.phase === 'migration'
  const codeLabel = migrate ? '原图库密码' : setup && profile.phase === 'setup' ? '初始化码' : '管理员恢复码'
  function switchTo(mode: typeof way) {
    fail('')
    choose(mode)
  }
  return (
    <div className="login accountFields">
      <form
        key={profile.phase + way}
        onSubmit={async (e) => {
          e.preventDefault()
          const { username, password, confirm, code } = Object.fromEntries(new FormData(e.currentTarget))
          if ((setup || recovery) && password !== confirm) return fail('两次输入的密码不一致。')
          if ((setup || recovery) && password === code) return fail('新密码不能与' + codeLabel + '相同。')
          busy(true)
          fail('')
          try {
            await api(setup ? 'setup' : recovery ? 'recover' : 'login', { username, password, code })
            changed()
          } catch (err) {
            fail(
              err === 429
                ? '请求过于频繁，请稍后再试。'
                : err === 409
                  ? '管理员已创建，请刷新后登录。'
                  : err === 400
                    ? '请检查账号格式和密码长度。'
                    : err === 401
                      ? setup || recovery
                        ? '验证失败，请检查' + codeLabel + '或使用新的恢复码。'
                        : '账号或凭据不正确，登录码可能已失效。'
                      : '暂时无法连接图库。',
            )
            busy(false)
          }
        }}
      >
        {brand}
        <div>
          <h2>
            {setup
              ? '创建超级管理员'
              : recovery
                ? '重置管理员密码'
                : pair
                  ? '使用一次性登录码'
                  : '登录私人图库'}
          </h2>
          <p>
            {desktop
              ? localSetup
                ? '创建本机 的本机账号，下一步选择图库文件夹。与 NAS 账号相互独立。'
                : setup || recovery
                  ? '请使用本机管理员恢复码。普通用户请联系管理员。'
                  : pair
                    ? '输入本机账号生成的登录码。'
                    : '使用本机 上的 One Pic 账号。'
              : setup
                ? migrate
                  ? '用旧密码确认图库归属。注册后请使用新账号登录。'
                  : profile.phase === 'claim'
                    ? '已发现原有图库，请在容器终端获取恢复码。'
                    : '请从主容器 /data/setup-code.txt 读取一次性初始化码。'
                : recovery
                  ? '普通用户请联系管理员重置密码。管理员可通过 NAS 本地终端恢复。'
                  : pair
                    ? '在已登录设备的「我的账号」中生成登录码，5 分钟内有效。'
                    : '使用这台 NAS 上的 One Pic 账号。'}
          </p>
        </div>
        {!recovery && <Identity />}
        {!localSetup && (setup || recovery || pair) && (
          <label>
            {pair ? '一次性登录码' : codeLabel}
            <input
              name="code"
              type={migrate ? 'password' : 'text'}
              required
              autoComplete="one-time-code"
              autoCapitalize="none"
              spellCheck={false}
            />
          </label>
        )}
        {setup || recovery ? (
          <NewPassword />
        ) : (
          !pair && (
            <label>
              密码
              <input name="password" type="password" autoComplete="current-password" required />
            </label>
          )
        )}
        {!localSetup && (setup || recovery) && recoveryHelp}
        {error && <p role="alert">{error}</p>}
        <button className="primary" disabled={saving}>
          {saving ? '正在验证…' : setup ? '创建管理员并进入' : recovery ? '重置密码并进入' : '进入图库'}
        </button>
        {!setup && (
          <div className="accountLinks">
            {way !== 'password' ? (
              <button type="button" className="textBtn" onClick={() => switchTo('password')}>
                返回密码登录
              </button>
            ) : (
              <button type="button" className="textBtn" onClick={() => switchTo('pair')}>
                用其他设备登录
              </button>
            )}
            {!recovery && (
              <button type="button" className="textBtn" onClick={() => switchTo('recover')}>
                忘记密码
              </button>
            )}
          </div>
        )}
      </form>
    </div>
  )
}
export function MyAccount({ user }: { user: User }) {
  const [code, set] = useState('')
  const [error, fail] = useState('')
  useEffect(() => {
    if (!code) return
    const timer = window.setTimeout(() => set(''), 300000)
    return () => clearTimeout(timer)
  }, [code])
  return (
    <section className="myAccount">
      <h3>
        <UserRound size={18} />
        {user.username} · {user.role === 'admin' ? '超级管理员' : '普通用户'}
      </h3>
      <details>
        <summary>修改密码</summary>
        <ChangePassword />
      </details>
      {!user.paired && (
        <details
          onToggle={(e) => {
            if (!e.currentTarget.open) set('')
          }}
        >
          <summary>让另一台设备登录</summary>
          <p>
            在自己的另一台设备上选择「用其他设备登录」，输入账号和下方登录码。对方将拥有此账号的权限，请勿分享。
          </p>
          {code && <output>{code}</output>}
          {error && <p role="alert">{error}</p>}
          <button
            className="textBtn"
            onClick={async () => {
              try {
                set((await api('pair', {})).code)
                fail('')
              } catch {
                fail('无法生成登录码，请重新登录。')
              }
            }}
          >
            {code ? '重新生成' : '生成一次性登录码'}
          </button>
          <small>5 分钟有效，使用后或本机退出后失效。</small>
        </details>
      )}
      <Logout />
    </section>
  )
}

function GrantNode({
  store,
  grant,
  checked,
  toggle,
  title,
  inherited = false,
}: {
  store: Store
  inherited?: boolean
  grant: Grant
  checked: (g: Grant) => boolean
  toggle: (g: Grant) => void
  title: string
}) {
  const [open, expand] = useState(false)
  const [entries, show] = useState<Choice[]>([])
  const [after, more] = useState('')
  const [loading, busy] = useState(false)
  const [error, fail] = useState(false)
  async function load(start = '') {
    busy(true)
    fail(false)
    try {
      const page = await store.browse(
        grant.mount,
        { relative: grant.relative, after: start },
        new AbortController().signal,
      )
      if (!page || page.current.token !== grant.token) throw Error()
      show(start ? [...entries, ...page.entries] : page.entries)
      more(page.after ?? '')
      expand(true)
    } catch {
      fail(true)
    } finally {
      busy(false)
    }
  }
  return (
    <div className="grantNode">
      <div>
        <button
          type="button"
          aria-label={'展开 ' + title}
          aria-expanded={open}
          disabled={loading}
          onClick={() => (open ? expand(false) : void load())}
        >
          {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
        </button>
        <label>
          <input
            type="checkbox"
            disabled={inherited}
            checked={inherited || checked(grant)}
            onChange={() => toggle(grant)}
          />
          <Folder size={17} />
          {title}
        </label>
      </div>
      {error && <small role="alert">无法读取，请刷新后重试。</small>}
      {open && (
        <>
          {entries.length === 0 && <small>没有子文件夹</small>}
          {entries.map(
            (entry) =>
              entry.token && (
                <GrantNode
                  key={entry.token}
                  store={store}
                  grant={{ mount: grant.mount, relative: entry.relative, token: entry.token }}
                  inherited={inherited || checked(grant)}
                  checked={checked}
                  toggle={toggle}
                  title={entry.relative.split('/').at(-1)!}
                />
              ),
          )}
          {after && (
            <button type="button" disabled={loading} className="textBtn" onClick={() => load(after)}>
              更多目录
            </button>
          )}
        </>
      )}
    </div>
  )
}
export function Accounts({ store, lock }: { store: Store; lock: () => void }) {
  const [users, set] = useState<Member[]>([])
  const [error, fail] = useState('')
  const [message, report] = useState('')
  const [editor, edit] = useState<{ action: 'create' | 'access' | 'reset'; user?: Member }>()
  const [grants, select] = useState<Grant[]>([])
  const [saving, busy] = useState(false)
  const title = (g: Grant) =>
    [store.folders.find((f) => f.id === g.mount)?.name ?? '已移除的挂载', g.relative]
      .filter(Boolean)
      .join(' / ')
  function toggle(g: Grant) {
    select((old) =>
      old.some((v) => v.token === g.token)
        ? old.filter((v) => v.token !== g.token)
        : [
            ...old.filter(
              (v) =>
                v.mount !== g.mount ||
                !(!g.relative || v.relative === g.relative || v.relative.startsWith(g.relative + '/')),
            ),
            g,
          ],
    )
  }
  const roots = store.folders.flatMap((f) =>
    f.mode
      ? (f.selection ?? []).flatMap((c) =>
          c.token && !c.unavailable ? [{ mount: f.id, token: c.token, relative: c.relative }] : [],
        )
      : [],
  )
  useEffect(() => {
    if (editor || saving) return
    let stopped = false
    async function refresh() {
      try {
        const data = await api('users')
        if (!stopped) set(data)
      } catch (err) {
        if (!stopped) {
          if (err === 401) lock()
          else fail('无法读取账号列表。')
        }
      }
    }
    void refresh()
    window.addEventListener('focus', refresh)
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh()
    }, 15000)
    return () => {
      stopped = true
      clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [editor, saving, lock])
  function open(action: 'create' | 'access' | 'reset', user?: Member) {
    fail('')
    report('')
    select(user?.grants ?? [])
    edit({ action, user })
  }
  async function save(action: string, user?: Member, fields?: object) {
    if (saving) return
    const info = user?.username ?? '新用户'
    if (action === 'disable' && !confirm('停用 ' + info + ' 并立即退出其所有设备？')) return
    const added = grants.filter((g) => !user?.grants.some((old) => old.token === g.token))
    const removed = user?.grants.filter((g) => !grants.some((next) => next.token === g.token)) ?? []
    if (
      action === 'access' &&
      !confirm(
        [
          '修改 ' + info + ' 的权限，保存后该用户需要重新登录。',
          ...added.map((g) => '允许 ' + title(g)),
          ...removed.map((g) => '撤回 ' + title(g)),
        ].join('\n'),
      )
    )
      return
    if (action === 'reset' && !confirm('重置 ' + info + ' 的密码并退出其所有设备？')) return
    fail('')
    report('')
    busy(true)
    try {
      set(await api('users', { action, id: user?.id, revision: user?.revision, ...fields }))
      edit(undefined)
      report(
        action === 'create'
          ? showcase
            ? '示例账号已创建。'
            : '普通账号已创建，首次登录需要修改初始密码。'
          : action === 'reset'
            ? '密码已重置，用户需要设置自己的密码。'
            : '账号设置已保存。',
      )
    } catch (err) {
      if (err === 401) lock()
      fail(
        err === 409
          ? '账号重名或设置已更新，请核对后刷新。'
          : err === 429
            ? '系统忙，请稍后重试。'
            : '未能保存，请检查账号、密码和目录权限。',
      )
    } finally {
      busy(false)
    }
  }
  return (
    <section className="usersPage">
      <div className="heading">
        <h1>账号管理</h1>
        {!editor && (
          <button className="primary right" onClick={() => open('create')}>
            <Plus size={17} />
            创建账号
          </button>
        )}
      </div>
      <p className="intro">
        {showcase && '可试用示例账号授权，无需填写密码。'}
        普通用户可以浏览、搜索和收藏授权目录的内容。管理员可在「图库文件夹」分配独立的个人图库，允许该用户上传和整理自己的原件。
      </p>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {editor ? (
        <form
          className="memberEditor accountFields"
          onSubmit={(e) => {
            e.preventDefault()
            const { username, password, confirm } = Object.fromEntries(new FormData(e.currentTarget))
            if (editor.action !== 'access' && password !== confirm) return fail('两次输入的密码不一致。')
            void save(editor.action, editor.user, { username, password, grants })
          }}
        >
          <h2>
            {editor.action === 'create'
              ? '创建普通账号'
              : editor.action === 'reset'
                ? '重置密码'
                : '可见文件夹'}{' '}
            {editor.user?.username}
          </h2>
          {editor.action === 'create' &&
            (showcase ? (
              <label>
                示例昵称
                <input name="username" autoComplete="off" placeholder="例如 家人" required maxLength={24} />
              </label>
            ) : (
              <Identity />
            ))}
          {!showcase && editor.action !== 'access' && <NewPassword temporary />}
          {editor.action !== 'reset' && (
            <>
              <h3>可见文件夹</h3>
              <p>勾选父目录会授权其全部子目录。只分享一部分时，请先展开父目录。</p>
              <div className="grantTree">
                {roots.map((g) => (
                  <GrantNode
                    key={g.token}
                    store={store}
                    grant={g}
                    title={title(g)}
                    checked={(g) => grants.some((v) => v.token === g.token)}
                    toggle={toggle}
                  />
                ))}
                {!roots.length && <p>尚未绑定目录。可先创建账号，稍后再授权。</p>}
              </div>
              <div className="grantTags">
                {grants.length ? (
                  grants.map((g) => (
                    <button
                      key={g.token}
                      type="button"
                      onClick={() => select(grants.filter((v) => v.token !== g.token))}
                    >
                      {title(g)}
                      <X size={14} />
                    </button>
                  ))
                ) : (
                  <small>未选择目录，该用户将看到空图库。</small>
                )}
              </div>
            </>
          )}
          <div className="accountLinks">
            <button
              className="soft"
              type="button"
              disabled={saving}
              onClick={() => {
                edit(undefined)
                fail('')
              }}
            >
              取消
            </button>
            <button className="primary" disabled={saving}>
              {editor.action === 'create' ? '确认创建' : '保存更改'}
            </button>
          </div>
        </form>
      ) : (
        <div className="memberList">
          {users.map((u) => {
            const admin = u.role === 'admin'
            return (
              <article key={u.id}>
                <span className={'symbol ' + (admin ? 'blue' : 'green')}>
                  {admin ? <ShieldCheck size={22} /> : <UserRound size={22} />}
                </span>
                <div>
                  <h3>
                    {u.username}
                    <small>
                      {admin ? '超级管理员' : u.disabled ? '已停用' : u.temporary ? '待修改密码' : '普通用户'}
                    </small>
                  </h3>
                  <p>{admin ? '全部图库' : u.grants.map(title).join('、') || '尚未授权目录'}</p>
                </div>
                {!admin && (
                  <div className="memberActions">
                    <button disabled={saving} className="textBtn" onClick={() => open('access', u)}>
                      可见文件夹
                    </button>
                    {!showcase && (
                      <button disabled={saving} className="textBtn" onClick={() => open('reset', u)}>
                        <KeyRound size={14} />
                        重置密码
                      </button>
                    )}
                    <button
                      disabled={saving}
                      className="textBtn"
                      onClick={() => save(u.disabled ? 'enable' : 'disable', u)}
                    >
                      {u.disabled ? '启用' : '停用'}
                    </button>
                  </div>
                )}
              </article>
            )
          })}
        </div>
      )}
    </section>
  )
}
