import { DurableObject } from 'cloudflare:workers'
import { Ledger } from './guard.mjs'
import { serve } from './service.mjs'
const now = () => Math.floor(Date.now() / 1000)
export class Guard extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env)
    this.ledger = new Ledger(ctx.storage.sql)
  }
  async reserve(input) {
    if (!(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(Date.now() + 600000)
    return this.ledger.reserve(input, now())
  }
  issue(nonce) {
    return this.ledger.issue(nonce, now())
  }
  consume(nonce, sid) {
    return this.ledger.consume(nonce, sid, now())
  }
  async alarm() {
    this.ledger.cleanup(now())
    if (this.ctx.storage.sql.exec('SELECT 1 FROM leases LIMIT 1').toArray().length) {
      await this.ctx.storage.setAlarm(Date.now() + 600000)
    }
  }
}
export default {
  fetch(request, env, ctx) {
    return serve(request, env, env.GUARD.getByName('steam-v1'), fetch, ctx)
  },
}
