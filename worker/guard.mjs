// 仅保存短期标记和匿名计数。关键操作同步执行，避免并发预留超过配额。
export class Ledger {
  constructor(sql) {
    this.sql = sql
    sql.exec(
      'CREATE TABLE IF NOT EXISTS leases (key TEXT PRIMARY KEY, value INTEGER NOT NULL, expires INTEGER NOT NULL)',
    )
    sql.exec('CREATE INDEX IF NOT EXISTS expiry ON leases(expires)')
  }
  read(key, now) {
    return this.sql
      .exec('SELECT value,expires FROM leases WHERE key=? AND expires>?', key, now)
      .toArray()[0]
  }
  put(key, value, expires) {
    this.sql.exec('INSERT OR REPLACE INTO leases VALUES(?,?,?)', key, value, expires)
  }
  remove(key) {
    this.sql.exec('DELETE FROM leases WHERE key=?', key)
  }
  cleanup(now) {
    this.sql.exec('DELETE FROM leases WHERE expires<=?', now)
  }
  quota(key, cost, max, window, now) {
    const row = this.read('count:' + key, now)
    if ((row?.value || 0) + cost > max) return Math.max(1, (row?.expires || now + window) - now)
    this.put('count:' + key, (row?.value || 0) + cost, row?.expires || now + window)
    return 0
  }
  reserve({ ip, action, session, user }, now) {
    if (action === 'bangumi') {
      const wait = this.quota('bangumi-ip:' + ip, 1, 90, 60, now)
      return { wait: wait || this.quota('bangumi-global', 1, 300, 60, now) }
    }
    let wait = this.quota('ip:' + ip, 1, 90, 60, now)
    if (wait) return { wait }
    if (['login', 'callback', 'exchange'].includes(action))
      return { wait: this.quota('auth:' + ip, 1, 15, 60, now) }
    if (!this.read('session:' + session, now)) return { invalid: true }
    if (action === 'logout') this.remove('session:' + session)
    if (action === 'summary') {
      wait = this.quota('account:' + user, 1, 5, 60, now)
      if (wait) return { wait }
      // 包含当前小时和之前 24 个整点桶，向上覆盖最近 24 小时。
      const hour = Math.floor(now / 3600)
      const total = this.sql
        .exec(
          "SELECT COALESCE(SUM(value),0) AS n FROM leases WHERE key GLOB 'hour:*' AND expires>?",
          now,
        )
        .toArray()[0].n
      if (total + 3 > 90000) return { wait: 3600 }
      const key = 'hour:' + hour
      this.put(key, (this.read(key, now)?.value || 0) + 3, (hour + 25) * 3600)
    }
    if (action === 'genres') return { wait: this.quota('genres', 1, 120, 60, now) }
    return { wait: 0 }
  }
  issue(nonce, now) {
    const key = 'nonce:' + nonce
    if (this.read(key, now)) return false
    this.put(key, 1, now + 660)
    this.put('grant:' + nonce, 1, now + 90)
    return true
  }
  consume(nonce, sid, now) {
    const key = 'grant:' + nonce
    if (!this.read(key, now)) return false
    this.remove(key)
    this.put('session:' + sid, 1, now + 3600)
    return true
  }
}
