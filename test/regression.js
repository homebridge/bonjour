'use strict'

const dgram = require('dgram')
const tape = require('tape')
const Bonjour = require('../')
const Service = require('../lib/Service.js')
const Prober = require('../lib/Prober.js')
const helpers = require('../lib/helpers.js')

const port = function (cb) {
  const s = dgram.createSocket('udp4')
  s.bind(0, function () {
    const p = s.address().port
    s.on('close', function () { cb(p) })
    s.close()
  })
}

// === e141abf — Server: continue past unanswered questions in multi-question queries ===

tape('Server still answers later questions when an earlier one has no records', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })
    const server = bonjour._server
    server.register({ name: 'Hit._tcp.local', type: 'PTR', ttl: 120, data: 'instance._tcp.local' })

    const responses = []
    server.mdns.respond = function (pkt) { responses.push(pkt) }

    server._respondToQuery({
      questions: [
        { name: 'Miss._tcp.local', type: 'PTR' },
        { name: 'Hit._tcp.local', type: 'PTR' }
      ]
    })

    t.equal(responses.length, 1, 'matched question still got a response')
    t.equal(responses[0].answers[0].name, 'Hit._tcp.local')
    bonjour.destroy(function () { t.end() })
  })
})

tape('Server answers every question of a multi-question query, in one packet', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })
    const server = bonjour._server
    server.register([
      { name: 'A._tcp.local', type: 'PTR', ttl: 120, data: 'a' },
      { name: 'B._tcp.local', type: 'PTR', ttl: 120, data: 'b' }
    ])

    const responses = []
    server.mdns.respond = function (pkt) { responses.push(pkt) }

    server._respondToQuery({
      questions: [
        { name: 'A._tcp.local', type: 'PTR' },
        { name: 'B._tcp.local', type: 'PTR' }
      ]
    })

    t.equal(responses.length, 1, 'one packet, not one per question')
    t.deepEqual(responses[0].answers.map(function (r) { return r.name }), ['A._tcp.local', 'B._tcp.local'], 'both questions answered')
    bonjour.destroy(function () { t.end() })
  })
})

tape('Server sends each record once when two questions share it', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })
    const server = bonjour._server
    server.register([
      { name: '_hap._tcp.local', type: 'PTR', ttl: 4500, data: 'Bridge._hap._tcp.local' },
      { name: 'Bridge._hap._tcp.local', type: 'SRV', ttl: 120, data: { port: 51826, target: 'host.local' } },
      { name: 'host.local', type: 'A', ttl: 120, data: '192.168.1.5' }
    ])

    const responses = []
    server.mdns.respond = function (pkt) { responses.push(pkt) }

    // The PTR answer pulls the SRV and A in as additionals; the second question
    // asks for the A record outright
    server._respondToQuery({
      questions: [
        { name: '_hap._tcp.local', type: 'PTR' },
        { name: 'host.local', type: 'A' }
      ]
    })

    t.equal(responses.length, 1)
    const all = responses[0].answers.concat(responses[0].additionals)
    t.equal(all.filter(function (r) { return r.type === 'A' }).length, 1, 'the A record appears once')
    t.ok(responses[0].answers.some(function (r) { return r.type === 'A' }), 'as an answer, since it was asked for')
    bonjour.destroy(function () { t.end() })
  })
})

tape('Server falls back to one packet per question when combined would not fit', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })
    const server = bonjour._server
    const big = 'x'.repeat(250)
    const records = []
    for (let i = 0; i < 4; i++) {
      records.push({ name: 'A._tcp.local', type: 'TXT', ttl: 120, data: [big + i] })
      records.push({ name: 'B._tcp.local', type: 'TXT', ttl: 120, data: [big + i] })
    }
    server.register(records)

    const responses = []
    server.mdns.respond = function (pkt) { responses.push(pkt) }

    server._respondToQuery({
      questions: [
        { name: 'A._tcp.local', type: 'TXT' },
        { name: 'B._tcp.local', type: 'TXT' }
      ]
    })

    t.equal(responses.length, 2, 'the two replies are sent separately, as before')
    bonjour.destroy(function () { t.end() })
  })
})

// === 4a620ff — Browser: handle null opts in constructor ===

tape('Browser does not throw when opts is explicitly null', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })
    t.doesNotThrow(function () { bonjour.find(null, function () {}) })
    bonjour.destroy(function () { t.end() })
  })
})

tape('Browser supports the find(fn) shorthand (recurses with null opts)', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })
    // eslint-disable-next-line array-callback-return
    t.doesNotThrow(function () { bonjour.find(function () {}) })
    bonjour.destroy(function () { t.end() })
  })
})

// === 5d21b57 — Service.stop() callback truly optional ===

tape('Service.stop() does not throw when called without callback on inactive service', function (t) {
  const s = new Service({ name: 'Foo', type: 'http', port: 3000 })
  t.equal(s._activated, false, 'precondition: service is inactive')
  t.doesNotThrow(function () { s.stop() })
  t.end()
})

tape('Service.stop(cb) on inactive service still invokes the callback', function (t) {
  const s = new Service({ name: 'Foo', type: 'http', port: 3000 })
  s.stop(function () {
    t.pass('callback fired')
    t.end()
  })
})

// === 3138182 — Server.unregister: case-insensitive name comparison ===

tape('Server.unregister matches names case-insensitively', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })
    const server = bonjour._server
    server.register({ name: 'Foo._TCP.local', type: 'PTR', ttl: 120, data: 'x' })
    t.equal(server.registry.PTR.length, 1, 'precondition: registered')
    server.unregister({ name: 'foo._tcp.LOCAL', type: 'PTR', ttl: 120, data: 'x' })
    t.equal(server.registry.PTR.length, 0, 'removed despite different casing')
    bonjour.destroy(function () { t.end() })
  })
})

tape('Server.unregister leaves non-matching records intact', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })
    const server = bonjour._server
    server.register([
      { name: 'A._tcp.local', type: 'PTR', ttl: 120, data: 'a' },
      { name: 'B._tcp.local', type: 'PTR', ttl: 120, data: 'b' }
    ])
    server.unregister({ name: 'a._TCP.LOCAL', type: 'PTR', ttl: 120, data: 'a' })
    t.equal(server.registry.PTR.length, 1, 'one record left')
    t.equal(server.registry.PTR[0].name, 'B._tcp.local', 'B was not removed')
    bonjour.destroy(function () { t.end() })
  })
})

tape('Server.unregister keeps other services sharing a record name', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })
    const server = bonjour._server

    // Two services of the same type share the type PTR name, and every service on
    // the host shares the A record name. Removing by name alone took the sibling
    // records down too, so unpublishing one bridge made the other undiscoverable
    // until its own re-announce - a back-off that reaches an hour.
    server.register([
      { name: '_hap._tcp.local', type: 'PTR', ttl: 4500, data: 'Bridge A._hap._tcp.local' },
      { name: '_hap._tcp.local', type: 'PTR', ttl: 4500, data: 'Bridge B._hap._tcp.local' },
      { name: 'myhost.local', type: 'A', ttl: 120, data: '192.168.1.10' },
      { name: 'myhost.local', type: 'A', ttl: 120, data: '10.0.0.5' }
    ])

    // goodbye records for Bridge A only, with ttl zeroed the way _tearDown does it
    server.unregister([
      { name: '_hap._tcp.local', type: 'PTR', ttl: 0, data: 'Bridge A._hap._tcp.local' },
      { name: 'MYHOST.LOCAL', type: 'A', ttl: 0, data: '192.168.1.10' }
    ])

    t.deepEqual(server.registry.PTR.map(r => r.data), ['Bridge B._hap._tcp.local'], 'Bridge B PTR survived')
    t.deepEqual(server.registry.A.map(r => r.data), ['10.0.0.5'], 'the other address record survived')

    bonjour.destroy(function () { t.end() })
  })
})

tape('Prober detaches its response listener when the service stops first', function (t) {
  const Prober = require('../lib/Prober.js')
  const EventEmitter = require('events').EventEmitter

  const mdns = new EventEmitter()
  mdns.query = function () { t.fail('should not have queried for a stopped service') }

  // stopped during the 0-250ms probe jitter, which is the window start() opens
  const service = { fqdn: 'Gone._hap._tcp.local', _activated: false, _destroyed: false }
  const prober = new Prober(mdns, service, function () {
    t.fail('the callback must not fire for a stopped service')
  })

  prober.start()
  t.equal(mdns.listenerCount('response'), 1, 'precondition: listener attached')

  prober.try()
  t.equal(mdns.listenerCount('response'), 0, 'listener detached rather than leaked')
  t.end()
})

tape('Browser re-adds a service after a goodbye with different casing', function (t) {
  const Browser = require('../lib/Browser.js')
  const browser = Object.create(Browser.prototype)
  require('events').EventEmitter.call(browser)
  browser.services = []
  browser._serviceMap = {}

  browser._addService({ fqdn: 'Bridge A._hap._tcp.local' })
  browser._removeService('bridge a._HAP._tcp.LOCAL')

  t.equal(browser.services.length, 0, 'the goodbye removed it from the list')
  t.deepEqual(Object.keys(browser._serviceMap), [], 'and left no stale cache key behind')

  // the service comes back - it must be treated as new, not as a cached update
  let ups = 0
  browser.on('up', function () { ups++ })
  const returning = { fqdn: 'Bridge A._hap._tcp.local' }
  if (browser._serviceMap[returning.fqdn]) {
    browser._updateService(returning)
  } else {
    browser._addService(returning)
  }

  t.equal(ups, 1, "'up' fired again for the returning service")
  t.equal(browser.services.length, 1, 'and it is back in the list')
  t.end()
})

// === 8d8d9aa — Browser: wildcard meta-PTR name comparison is case-insensitive ===

tape('Browser wildcard accepts a meta-enumeration PTR with mixed-case name', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })
    const queries = []
    bonjour._server.mdns.query = function (name, type) { queries.push({ name, type }) }

    const browser = bonjour.find()
    queries.length = 0

    browser._onresponse({
      answers: [{ type: 'PTR', name: '_Services._DNS-SD._UDP.local', data: '_http._tcp.local' }],
      additionals: []
    }, { address: '127.0.0.1', port: 5353 })

    t.ok(queries.some(function (q) { return q.name === '_http._tcp.local' }),
      'queried for the service type carried by a mixed-case meta-PTR')
    bonjour.destroy(function () { t.end() })
  })
})

// === 61d9f11 — Browser: dedup wildcard PTR queries by service type, not parent name ===

tape('Browser wildcard does not re-query for an already-discovered service type', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })
    const queries = []
    bonjour._server.mdns.query = function (name, type) { queries.push({ name, type }) }

    const browser = bonjour.find()
    queries.length = 0

    const packet = {
      answers: [{ type: 'PTR', name: '_services._dns-sd._udp.local', data: '_http._tcp.local' }],
      additionals: []
    }
    browser._onresponse(packet, { address: '127.0.0.1', port: 5353 })
    browser._onresponse(packet, { address: '127.0.0.1', port: 5353 })

    const httpQueries = queries.filter(function (q) { return q.name === '_http._tcp.local' })
    t.equal(httpQueries.length, 1, 'second identical PTR did not trigger another query')
    bonjour.destroy(function () { t.end() })
  })
})

tape('Browser wildcard still queries for distinct service types', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })
    const queries = []
    bonjour._server.mdns.query = function (name, type) { queries.push({ name, type }) }

    const browser = bonjour.find()
    queries.length = 0

    browser._onresponse({
      answers: [
        { type: 'PTR', name: '_services._dns-sd._udp.local', data: '_http._tcp.local' },
        { type: 'PTR', name: '_services._dns-sd._udp.local', data: '_ftp._tcp.local' }
      ],
      additionals: []
    }, { address: '127.0.0.1', port: 5353 })

    t.ok(queries.some(function (q) { return q.name === '_http._tcp.local' }), 'queried http')
    t.ok(queries.some(function (q) { return q.name === '_ftp._tcp.local' }), 'queried ftp')
    bonjour.destroy(function () { t.end() })
  })
})

// === c0fc44d — Prober: unref the initial probe-jitter timer ===

tape('Prober.start() unrefs the initial jitter timer', function (t) {
  const realSetTimeout = global.setTimeout
  let firstFake = null
  global.setTimeout = function (fn, delay) {
    if (firstFake === null) {
      let refed = true
      firstFake = {
        unref: function () { refed = false; return this },
        ref: function () { refed = true; return this },
        hasRef: function () { return refed }
      }
      return firstFake
    }
    return realSetTimeout(fn, delay)
  }

  const fakeMdns = { on: function () {}, query: function () {}, removeListener: function () {} }
  const fakeService = { _activated: true, _destroyed: false, fqdn: 'foo._tcp.local' }
  const prober = new Prober(fakeMdns, fakeService, function () {})
  prober.start()

  global.setTimeout = realSetTimeout

  t.ok(firstFake, 'jitter timer was scheduled')
  t.equal(firstFake.hasRef(), false, "jitter timer is unref'd so it does not block process exit")
  t.end()
})

// === 025e0cd — Service: restore exponential re-announce backoff ===

tape('Service re-announce delay accumulates 3x across timer firings', function (t) {
  const s = new Service({ name: 'Foo', type: 'http', port: 3000 })
  s._activated = true
  s.packet = s._records()

  const realSetTimeout = global.setTimeout
  const scheduled = []
  global.setTimeout = function (fn, delay) {
    scheduled.push({ fn, delay })
    return { unref: function () { return this } }
  }

  let pendingCb
  s.on('service-announce-request', function (pkt, silent, cb) { pendingCb = cb })

  s.announce()
  pendingCb()
  t.equal(scheduled[0].delay, 3000, 'first re-announce scheduled at 3 s')

  scheduled[0].fn()
  pendingCb()
  t.equal(scheduled[1].delay, 9000, 'second re-announce at 9 s (multiplier accumulated, not reset)')

  scheduled[1].fn()
  pendingCb()
  t.equal(scheduled[2].delay, 27000, 'third re-announce at 27 s')

  global.setTimeout = realSetTimeout
  s._destroyed = true
  t.end()
})

tape('Service.announce() (public entry) resets delay back to 1 s', function (t) {
  const s = new Service({ name: 'Foo', type: 'http', port: 3000 })
  s._activated = true
  s.packet = s._records()

  const realSetTimeout = global.setTimeout
  const scheduled = []
  global.setTimeout = function (fn, delay) {
    scheduled.push({ fn, delay })
    return { unref: function () { return this } }
  }

  let pendingCb
  s.on('service-announce-request', function (pkt, silent, cb) { pendingCb = cb })

  s.announce()
  pendingCb()
  scheduled[0].fn()
  pendingCb()
  t.equal(scheduled[1].delay, 9000, 'walked the timer chain to 9 s')

  s.announce()
  pendingCb()
  t.equal(scheduled[2].delay, 3000, 'public announce() reset delay back to 1 s')

  global.setTimeout = realSetTimeout
  s._destroyed = true
  t.end()
})

// === 87068e8 — Service: don't resurrect a torn-down service in announce callback ===

tape('onAnnounceComplete bails out when service was deactivated mid-announce', function (t) {
  const s = new Service({ name: 'Foo', type: 'http', port: 3000 })
  s._activated = true
  s.packet = s._records()

  const realSetTimeout = global.setTimeout
  let scheduledNext = false
  global.setTimeout = function () {
    scheduledNext = true
    return { unref: function () { return this } }
  }

  let upFired = false
  s.on('up', function () { upFired = true })
  s.on('service-announce-request', function () {})

  s.announce()
  s._activated = false // user calls stop() between announce() and the respond callback

  s.onAnnounceComplete() // mdns invokes the announce-complete callback

  global.setTimeout = realSetTimeout

  t.equal(s._activated, false, 'remained inactive — not resurrected')
  t.equal(s.published, false, 'not marked published')
  t.equal(upFired, false, 'no spurious up event')
  t.equal(scheduledNext, false, 'no follow-up re-announce scheduled')
  t.end()
})

tape('onAnnounceComplete bails out for destroyed services', function (t) {
  const s = new Service({ name: 'Foo', type: 'http', port: 3000 })
  s._activated = true
  s.packet = s._records()
  s._destroyed = true

  s.on('service-announce-request', function () {})
  s.onAnnounceComplete()

  t.equal(s.published, false, 'destroyed service not marked published')
  t.end()
})

// === 7768312 — Browser: suppress no-op 'update' events when nothing changed ===

const buildAnnouncePacket = function (txtBlocks) {
  return {
    answers: [
      { type: 'PTR', name: '_test._tcp.local', ttl: 4500, data: 'X._test._tcp.local' },
      { type: 'SRV', name: 'X._test._tcp.local', ttl: 120, data: { port: 3000, target: 'host.local' } },
      { type: 'TXT', name: 'X._test._tcp.local', ttl: 4500, data: txtBlocks },
      { type: 'A', name: 'host.local', ttl: 120, data: '10.0.0.1' }
    ],
    additionals: []
  }
}

tape('Browser does not emit update for repeated identical announcements', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })
    const browser = bonjour.find({ type: 'test' })

    let upCount = 0
    let updateCount = 0
    browser.on('up', function () { upCount++ })
    browser.on('update', function () { updateCount++ })

    browser._onresponse(buildAnnouncePacket([Buffer.from('a=1')]), { address: '127.0.0.1', port: 5353 })
    // re-announce from a different referer — only the rinfo changes, not the service
    browser._onresponse(buildAnnouncePacket([Buffer.from('a=1')]), { address: '127.0.0.2', port: 5353 })
    browser._onresponse(buildAnnouncePacket([Buffer.from('a=1')]), { address: '127.0.0.3', port: 5353 })

    t.equal(upCount, 1, 'up emitted once')
    t.equal(updateCount, 0, "no 'update' for identical re-announces")
    bonjour.destroy(function () { t.end() })
  })
})

tape('Browser still emits update when user-visible TXT actually changes', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })
    const browser = bonjour.find({ type: 'test' })

    let updateCount = 0
    browser.on('update', function () { updateCount++ })

    browser._onresponse(buildAnnouncePacket([Buffer.from('a=1')]), { address: '127.0.0.1', port: 5353 })
    browser._onresponse(buildAnnouncePacket([Buffer.from('a=2')]), { address: '127.0.0.1', port: 5353 })

    t.equal(updateCount, 1, 'update fires once when TXT changed')
    bonjour.destroy(function () { t.end() })
  })
})

// === f5e1333 — Bonjour.destroy() broadcasts goodbye records ===

tape('Bonjour.destroy() broadcasts ttl=0 goodbye PTR records before closing', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })

    const respondCalls = []
    const orig = bonjour._server.mdns.respond.bind(bonjour._server.mdns)
    bonjour._server.mdns.respond = function (records) {
      respondCalls.push(records)
      return orig.apply(null, arguments)
    }

    bonjour.publish({ name: 'GoodbyeTest', type: 'goodbye', port: 3000, probe: false })
      .on('up', function () {
        const announceCount = respondCalls.length
        bonjour.destroy(function () {
          const newCalls = respondCalls.slice(announceCount)
          const allRecords = newCalls.flatMap(function (rs) { return Array.isArray(rs) ? rs : [rs] })
          const goodbyePtrs = allRecords.filter(function (r) { return r.type === 'PTR' && r.ttl === 0 })
          t.ok(goodbyePtrs.length > 0, 'at least one ttl=0 PTR record was broadcast')
          t.ok(goodbyePtrs.some(function (r) { return r.data === 'GoodbyeTest._goodbye._tcp.local' }),
            'goodbye for our service was broadcast')
          t.end()
        })
      })
  })
})

tape('Bonjour.destroy(cb) callback fires after teardown completes', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })
    bonjour.publish({ name: 'CbTest', type: 'cbtest', port: 3000, probe: false })
      .on('up', function () {
        bonjour.destroy(function () {
          t.pass('destroy callback fired')
          t.end()
        })
      })
  })
})

// === 48c0393 — Server: warn instead of crash when mdns.respond callback errors ===

tape('mdns.respond callback error does not raise uncaughtException', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })

    let uncaught = null
    const onUncaught = function (err) { uncaught = err }
    process.on('uncaughtException', onUncaught)

    // attach an error listener so that, in versions where the server emits
    // 'error' rather than warning, the EventEmitter does not itself raise
    bonjour.on('error', function () {})

    bonjour._server.mdns.respond = function (records, cb) {
      setImmediate(function () { if (cb) cb(new Error('post-shutdown send error')) })
    }

    bonjour._server.register({ name: 'X._tcp.local', type: 'PTR', ttl: 120, data: 'a' })
    bonjour._server._respondToQuery({ questions: [{ name: 'X._tcp.local', type: 'PTR' }] })

    setTimeout(function () {
      process.removeListener('uncaughtException', onUncaught)
      t.equal(uncaught, null, 'no uncaughtException from a benign respond callback error')
      bonjour.destroy(function () { t.end() })
    }, 50)
  })
})

// === ab7d952 — meta-enumeration PTR included in goodbye records ===

tape('goodbye includes meta-enum PTR for addUnsafeServiceEnumerationRecord services', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })

    const respondCalls = []
    const orig = bonjour._server.mdns.respond.bind(bonjour._server.mdns)
    bonjour._server.mdns.respond = function (records) {
      respondCalls.push(records)
      return orig.apply(null, arguments)
    }

    const service = bonjour.publish({
      name: 'MetaTest',
      type: 'meta',
      port: 3000,
      probe: false,
      addUnsafeServiceEnumerationRecord: true
    })

    service.on('up', function () {
      const announceCount = respondCalls.length
      service.stop(function () {
        const newCalls = respondCalls.slice(announceCount)
        const allRecords = newCalls.flatMap(function (rs) { return Array.isArray(rs) ? rs : [rs] })
        const metaGoodbye = allRecords.filter(function (r) {
          return r.name === '_services._dns-sd._udp.local' && r.type === 'PTR' && r.ttl === 0
        })
        t.ok(metaGoodbye.length > 0, 'meta-enum PTR included in goodbye records')
        t.equal(metaGoodbye[0].data, '_meta._tcp.local')
        bonjour.destroy(function () { t.end() })
      })
    })
  })
})

tape('goodbye for a non-meta service does not emit a meta-enum PTR', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })

    const respondCalls = []
    const orig = bonjour._server.mdns.respond.bind(bonjour._server.mdns)
    bonjour._server.mdns.respond = function (records) {
      respondCalls.push(records)
      return orig.apply(null, arguments)
    }

    const service = bonjour.publish({ name: 'NoMeta', type: 'plain', port: 3000, probe: false })

    service.on('up', function () {
      const announceCount = respondCalls.length
      service.stop(function () {
        const newCalls = respondCalls.slice(announceCount)
        const allRecords = newCalls.flatMap(function (rs) { return Array.isArray(rs) ? rs : [rs] })
        const metaGoodbye = allRecords.filter(function (r) {
          return r.name === '_services._dns-sd._udp.local' && r.type === 'PTR'
        })
        t.equal(metaGoodbye.length, 0, 'no meta-enum PTR when service did not advertise one')
        bonjour.destroy(function () { t.end() })
      })
    })
  })
})

// === aa7c289 — surface mdns errors via Bonjour 'error' event ===

tape('Bonjour emits error event when mdns.respond callback fails', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })

    let received = null
    bonjour.on('error', function (err) { received = err })

    bonjour._server.mdns.respond = function (records, cb) {
      setImmediate(function () { if (cb) cb(new Error('boom')) })
    }

    bonjour._server.register({ name: 'X._tcp.local', type: 'PTR', ttl: 120, data: 'a' })
    bonjour._server._respondToQuery({ questions: [{ name: 'X._tcp.local', type: 'PTR' }] })

    setTimeout(function () {
      t.ok(received instanceof Error, 'error event fired')
      t.equal(received.message, 'boom')
      bonjour.destroy(function () { t.end() })
    }, 50)
  })
})

tape('Bonjour forwards underlying mdns socket errors via the error event', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })

    let received = null
    bonjour.on('error', function (err) { received = err })

    bonjour._server.mdns.emit('error', new Error('socket boom'))

    setImmediate(function () {
      t.ok(received instanceof Error, 'socket error forwarded')
      t.equal(received.message, 'socket boom')
      bonjour.destroy(function () { t.end() })
    })
  })
})

// === Registry._tearDown: shared A/AAAA records survive a sibling unpublishing ===

tape('unpublishing one service keeps the address records its siblings share', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })
    const server = bonjour._server

    // Two services on ONE host, so both contribute identical A records. The
    // registry stores a single copy, which is exactly why removing "this
    // service's" copy used to take the other service's addresses with it.
    const one = bonjour.publish({ name: 'One', type: 'test', port: 3000, probe: false })
    const two = bonjour.publish({ name: 'Two', type: 'test', port: 3001, probe: false })

    setTimeout(function () {
      const addressesFor = function (service) {
        return service._records().filter(function (r) { return r.type === 'A' || r.type === 'AAAA' })
      }
      const shared = addressesFor(two)
      t.ok(shared.length > 0, 'precondition: the surviving service has address records')

      const goodbyes = []
      const respond = server.mdns.respond.bind(server.mdns)
      server.mdns.respond = function (packet, cb) {
        const records = Array.isArray(packet) ? packet : (packet.answers || [])
        records.forEach(function (r) { if (r.ttl === 0) goodbyes.push(r) })
        return respond(packet, cb)
      }

      one.stop(function () {
        const survives = function (record) {
          return (server.registry[record.type] || []).some(helpers.isSameRecord(record))
        }

        t.ok(shared.every(survives), 'the surviving service still has its address records registered')
        t.notOk(
          goodbyes.some(function (g) { return shared.some(helpers.isSameRecord(g)) }),
          'no goodbye was sent for an address the surviving service still uses'
        )

        // The service that stopped must still have withdrawn its own unique records
        t.ok(goodbyes.some(function (g) { return g.type === 'SRV' }), 'its own SRV was withdrawn')

        server.mdns.respond = respond
        bonjour.destroy(function () { t.end() })
      })
    }, 100)
  })
})

// === Server.register / unregister: one definition of "the same record" ===

tape('register treats names case-insensitively, as unregister does', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })
    const server = bonjour._server

    // DNS compares names case-insensitively, so these are one record, not two.
    // Registering exactly but unregistering case-insensitively is how the two
    // sides drift apart: two entries go in and a single unregister takes both.
    server.register({ name: 'Foo.local', type: 'A', ttl: 120, data: '1.2.3.4' })
    server.register({ name: 'foo.LOCAL', type: 'A', ttl: 120, data: '1.2.3.4' })

    t.equal(server.registry.A.length, 1, 'stored once, not twice')

    server.unregister({ name: 'FOO.local', type: 'A', ttl: 120, data: '1.2.3.4' })
    t.equal(server.registry.A.length, 0, 'and removed by any casing')

    bonjour.destroy(function () { t.end() })
  })
})

tape('register still keeps records that differ only in their data', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })
    const server = bonjour._server

    // Same name, different address: a dual-homed host, and both are real records
    server.register({ name: 'foo.local', type: 'A', ttl: 120, data: '1.2.3.4' })
    server.register({ name: 'foo.local', type: 'A', ttl: 120, data: '5.6.7.8' })

    t.equal(server.registry.A.length, 2, 'both kept')

    bonjour.destroy(function () { t.end() })
  })
})

// === A name clash must not withdraw the other device's records, or crash ===

// A stand-in network: records what is sent and, when asked, answers every probe
// as though another device already owns the name
const clashNetwork = function (opts) {
  const EventEmitter = require('events').EventEmitter
  const mdns = new EventEmitter()
  mdns.sent = []
  mdns.query = function (name, type, cb) {
    mdns.sent.push({ query: name })
    setImmediate(function () {
      if (cb) cb()
      if (opts && opts.taken) {
        mdns.emit('response', { answers: [{ type: 'SRV', name, ttl: 120, data: { port: 9, target: 'other.local' } }], additionals: [] })
      }
    })
  }
  mdns.respond = function (packet, cb) {
    mdns.sent.push({ respond: Array.isArray(packet) ? packet : packet.answers })
    if (cb) setImmediate(cb) // a real socket confirms the send later, never synchronously
  }
  const server = new EventEmitter()
  server.mdns = mdns
  server.register = function () {}
  server.unregister = function () {}
  return server
}

// this library unrefs its timers, so a test waiting on the probe has to keep the
// process alive itself or it exits before the probe runs
const keepAlive = function (t) {
  const timer = setInterval(function () {}, 1000)
  t.teardown(function () { clearInterval(timer) })
}

const goodbyesSent = function (mdns) {
  return mdns.sent.filter(function (s) { return s.respond && s.respond.some(function (r) { return r.ttl === 0 }) })
}

tape('Registry sends no goodbye for a name another device owns', function (t) {
  keepAlive(t)
  const Registry = require('../lib/Registry.js')
  const server = clashNetwork({ taken: true })
  const service = new Registry(server).publish({ name: 'Taken', type: 'hap', port: 51826, host: 'me.local' })
  service.on('error', function (err) {
    t.match(err.message, /already in use/, 'the clash is reported')
    t.deepEqual(goodbyesSent(server.mdns), [], 'no goodbye for the other device\'s name')
    t.end()
  })
})

tape('Registry does not crash on a name clash when nobody listens for errors', function (t) {
  keepAlive(t)
  const Registry = require('../lib/Registry.js')
  const server = clashNetwork({ taken: true })
  const warn = console.warn
  const warnings = []
  console.warn = function () { warnings.push(Array.prototype.join.call(arguments, ' ')) }
  // Like HAP-NodeJS: no 'error' listener. Unhandled, the error throws out of a
  // network callback and ends the process
  const service = new Registry(server).publish({ name: 'Taken', type: 'hap', port: 51826, host: 'me.local' })
  setTimeout(function () {
    console.warn = warn
    t.equal(warnings.length, 1, 'warned once instead')
    t.match(warnings[0], /already in use/)
    t.equal(service._activated, false, 'and the service stopped')
    t.end()
  }, 400)
})

tape('Registry sends no goodbye for a service stopped while still probing', function (t) {
  const Registry = require('../lib/Registry.js')
  const server = clashNetwork()
  const service = new Registry(server).publish({ name: 'Early', type: 'hap', port: 51826, host: 'me.local' })
  service.stop(function () {
    t.deepEqual(goodbyesSent(server.mdns), [], 'nothing was announced, so nothing to withdraw')
    t.equal(service.published, false)
    t.end()
  })
})

tape('Registry still says goodbye for a service it announced', function (t) {
  keepAlive(t)
  const Registry = require('../lib/Registry.js')
  const server = clashNetwork()
  const service = new Registry(server).publish({ name: 'Announced', type: 'hap', port: 51826, host: 'me.local', probe: false })
  service.on('up', function () {
    service.stop(function () {
      const goodbyes = goodbyesSent(server.mdns)
      t.equal(goodbyes.length, 1, 'one goodbye packet')
      t.ok(goodbyes[0].respond.some(function (r) { return r.type === 'SRV' && r.name === 'Announced._hap._tcp.local' }), 'withdrawing its own SRV')
      t.end()
    })
  })
})

// === One-shot (legacy unicast) lookups get a reply sent straight back to them ===

tape('Server replies to a one-shot lookup by unicast, as a normal DNS answer', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })
    const server = bonjour._server
    const record = { name: 'host.local', type: 'A', ttl: 120, flush: true, data: '192.168.1.5' }
    server.register(record)

    const sent = []
    server.mdns.respond = function (pkt, rinfo) { sent.push({ pkt, rinfo }) }

    const query = { id: 4242, questions: [{ name: 'host.local', type: 'A' }] }
    withAddress('192.168.1.5', function () {
      server._respondToQuery(query, { address: '192.168.1.99', port: 40000 })
    })

    t.equal(sent.length, 1)
    t.deepEqual(sent[0].rinfo, { address: '192.168.1.99', port: 40000 }, 'sent to the asker, not multicast')
    t.equal(sent[0].pkt.id, 4242, 'echoes the query id')
    t.deepEqual(sent[0].pkt.questions, query.questions, 'repeats the question')
    t.equal(sent[0].pkt.answers[0].ttl, 10, 'records live at most 10 seconds')
    t.equal(sent[0].pkt.answers[0].flush, false, 'without the cache-flush bit')
    t.equal(record.ttl, 120, 'the registered record itself is untouched')
    bonjour.destroy(function () { t.end() })
  })
})

tape('Server still multicasts its reply to a query from the mDNS port', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })
    const server = bonjour._server
    server.register({ name: 'host.local', type: 'A', ttl: 120, flush: true, data: '192.168.1.5' })

    const sent = []
    server.mdns.respond = function (pkt, rinfo) { sent.push({ pkt, rinfo }) }

    server._respondToQuery({ id: 0, questions: [{ name: 'host.local', type: 'A' }] }, { address: '192.168.1.99', port: p })

    t.equal(sent.length, 1)
    t.equal(typeof sent[0].rinfo, 'function', 'no address given, so it goes to the multicast group')
    t.equal(sent[0].pkt.answers[0].ttl, 120)
    bonjour.destroy(function () { t.end() })
  })
})

tape('A plain DNS client on another port gets an answer back', function (t) {
  const dnsPacket = require('dns-packet')
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })
    bonjour._server.register({ name: 'host.local', type: 'A', ttl: 120, flush: true, data: '192.168.1.5' })

    const client = dgram.createSocket('udp4')
    const timer = setTimeout(function () {
      t.fail('no reply reached the client')
      client.close()
      bonjour.destroy(function () { t.end() })
    }, 2000)

    client.on('message', function (msg) {
      clearTimeout(timer)
      const reply = dnsPacket.decode(msg)
      t.equal(reply.id, 777, 'the reply matches the query')
      t.deepEqual(reply.answers.map(function (a) { return a.data }), ['192.168.1.5'])
      t.equal(reply.answers[0].ttl, 10)
      client.close()
      bonjour.destroy(function () { t.end() })
    })

    client.bind(0, '127.0.0.1', function () {
      const query = dnsPacket.encode({ type: 'query', id: 777, questions: [{ name: 'host.local', type: 'A' }] })
      // give the responder's socket a moment to bind before asking
      setTimeout(function () { client.send(query, p, '127.0.0.1') }, 100)
    })
  })
})

// === A TXT update must not fire 'up' again ===

tape('Service fires up once, not again on every TXT update', function (t) {
  const Registry = require('../lib/Registry.js')
  const server = clashNetwork()
  keepAlive(t)
  const service = new Registry(server).publish({ name: 'Steady', type: 'hap', port: 51826, host: 'me.local', probe: false })
  let ups = 0
  service.on('up', function () {
    ups++
    if (ups === 1) {
      service.updateTxt({ 'c#': 2 })
      service.updateTxt({ 'c#': 3 })
    }
  })
  setTimeout(function () {
    t.equal(ups, 1, 'still the one up')
    t.equal(service.published, true, 'and still published')
    t.end()
  }, 100)
})

// === Known-answer suppression (RFC 6762 7.1) ===

const knownAnswerServer = function (p) {
  const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })
  const server = bonjour._server
  server.register([
    { name: '_hap._tcp.local', type: 'PTR', ttl: 4500, data: 'One._hap._tcp.local' },
    { name: '_hap._tcp.local', type: 'PTR', ttl: 4500, data: 'Two._hap._tcp.local' },
    { name: 'One._hap._tcp.local', type: 'SRV', ttl: 120, data: { port: 1, target: 'one.local' } },
    { name: 'Two._hap._tcp.local', type: 'SRV', ttl: 120, data: { port: 2, target: 'two.local' } }
  ])
  const responses = []
  server.mdns.respond = function (pkt) { responses.push(pkt) }
  return { bonjour, server, responses }
}

const ptrQuery = function (known) {
  return { questions: [{ name: '_hap._tcp.local', type: 'PTR' }], answers: known }
}

tape('Server leaves out an answer the querier already holds', function (t) {
  port(function (p) {
    const { bonjour, server, responses } = knownAnswerServer(p)
    server._respondToQuery(ptrQuery([{ name: '_hap._tcp.local', type: 'PTR', ttl: 4000, data: 'One._hap._tcp.local' }]))

    t.equal(responses.length, 1)
    t.deepEqual(responses[0].answers.map(function (r) { return r.data }), ['Two._hap._tcp.local'], 'only the PTR it lacks')
    t.deepEqual(responses[0].additionals.map(function (r) { return r.name }), ['Two._hap._tcp.local'], 'and only that one\'s SRV')
    bonjour.destroy(function () { t.end() })
  })
})

tape('Server sends nothing when the querier already holds every answer', function (t) {
  port(function (p) {
    const { bonjour, server, responses } = knownAnswerServer(p)
    server._respondToQuery(ptrQuery([
      { name: '_hap._tcp.local', type: 'PTR', ttl: 4500, data: 'One._hap._tcp.local' },
      { name: '_HAP._tcp.local', type: 'PTR', ttl: 4500, data: 'Two._hap._tcp.local' }
    ]))

    t.equal(responses.length, 0)
    bonjour.destroy(function () { t.end() })
  })
})

tape('Server still sends an answer the querier holds with under half its lifetime left', function (t) {
  port(function (p) {
    const { bonjour, server, responses } = knownAnswerServer(p)
    server._respondToQuery(ptrQuery([{ name: '_hap._tcp.local', type: 'PTR', ttl: 2000, data: 'One._hap._tcp.local' }]))

    t.equal(responses.length, 1)
    t.equal(responses[0].answers.length, 2, 'both PTRs, so the querier can refresh the old one')
    bonjour.destroy(function () { t.end() })
  })
})

// === A change of the host's address is announced, not left stale until a restart ===

const withAddress = function (address, fn) {
  const os = require('os')
  const real = os.networkInterfaces
  os.networkInterfaces = function () {
    return { en0: [{ address, family: 'IPv4', internal: false, netmask: '255.255.255.0', cidr: address + '/24' }] }
  }
  try {
    return fn()
  } finally {
    os.networkInterfaces = real
  }
}

const watchedService = function (t, cb) {
  const Registry = require('../lib/Registry.js')
  const server = clashNetwork()
  server.unregistered = []
  server.unregister = function (records) { server.unregistered.push(records) }
  keepAlive(t)
  const service = withAddress('192.168.1.5', function () {
    return new Registry(server).publish({ name: 'Mover', type: 'hap', port: 51826, host: 'me.local', probe: false })
  })
  service.once('up', function () { cb(service, server) })
}

const announcedAddresses = function (server) {
  return server.mdns.sent
    .filter(function (s) { return s.respond })
    .map(function (s) { return s.respond.filter(function (r) { return r.type === 'A' }).map(function (r) { return r.data }) })
}

tape('Service announces its new address when the host\'s address changes', function (t) {
  watchedService(t, function (service, server) {
    withAddress('192.168.1.77', function () { service._checkAddresses() })

    setImmediate(function () {
      const announced = announcedAddresses(server)
      t.deepEqual(announced[announced.length - 1], ['192.168.1.77'], 'the new address went out')
      t.ok(server.unregistered.some(function (records) { return records.some(function (r) { return r.data === '192.168.1.5' }) }), 'the old address is no longer answered for')
      t.ok(service.packet.some(function (r) { return r.type === 'A' && r.flush }), 'with the cache-flush bit, so listeners drop the old one')
      service.stop()
      t.end()
    })
  })
})

tape('Service announces nothing extra while its address stays the same', function (t) {
  watchedService(t, function (service, server) {
    const before = server.mdns.sent.length
    withAddress('192.168.1.5', function () { service._checkAddresses() })
    t.equal(server.mdns.sent.length, before)
    service.stop()
    t.end()
  })
})

tape('Service stops watching its address once stopped', function (t) {
  watchedService(t, function (service) {
    t.ok(service._addressTimer, 'watching while published')
    service.stop(function () {
      t.equal(service._addressTimer, undefined, 'and not after')
      t.end()
    })
  })
})

// === A TXT update at the wrong moment must not drop records or crash ===

// A stand-in network that also records what the server was asked to answer for
const recordingNetwork = function () {
  const server = clashNetwork()
  server.registered = []
  server.unregistered = []
  server.register = function (records) { server.registered.push(records) }
  server.unregister = function (records) { server.unregistered.push(records) }
  return server
}

tape('Service keeps its records when the TXT changes while the first announcement is going out', function (t) {
  keepAlive(t)
  const Registry = require('../lib/Registry.js')
  const server = recordingNetwork()
  // No probe, so publish() announces at once: the send is confirmed a moment later
  const service = new Registry(server).publish({ name: 'Early', type: 'hap', port: 51826, host: 'me.local', probe: false, txt: { v: 'old' } })
  service.updateTxt({ v: 'new' })

  let ups = 0
  service.on('up', function () { ups++ })
  setTimeout(function () {
    t.equal(ups, 1, 'up fired once')
    t.ok(Array.isArray(service.packet), 'the service still has records')
    const last = server.registered[server.registered.length - 1]
    t.ok(last && last.some(function (r) { return r.type === 'TXT' && String(r.data[0]) === 'v=new' }), 'and the new TXT is the one answered for')

    // The re-announcement, 3 seconds later, used to hand the server null and crash
    service._emitAnnounce()
    t.ok(server.registered.every(Array.isArray), 'a re-announcement sends real records')
    service.stop()
    t.end()
  }, 50)
})

tape('Service keeps one re-announcement schedule when two announcements are confirmed', function (t) {
  watchedService(t, function (service) {
    // 'up' fires just before the first confirmation schedules the re-announcement
    setImmediate(function () {
      const first = service.timer
      t.ok(first, 'precondition: a re-announcement is scheduled')
      service.onAnnounceComplete()
      t.notEqual(service.timer, first, 'the second confirmation scheduled its own')
      t.equal(first._destroyed, true, 'and cancelled the first')
      service.stop()
      t.end()
    })
  })
})

tape('Service.updateTxt on a stopped service withdraws nothing', function (t) {
  watchedService(t, function (service, server) {
    service.stop(function () {
      const before = server.unregistered.length
      // Its address records are shared with every other service on the host
      service.updateTxt({ v: 'new' })
      t.equal(server.unregistered.length, before, 'no records taken away')
      t.equal(service.packet, null, 'the new TXT is picked up at the next start')
      t.end()
    })
  })
})

tape('Service stopped from its own up listener is not announced again', function (t) {
  watchedService(t, function (service) {
    // watchedService calls back from inside the 'up' listener
    service.stop()
    setImmediate(function () {
      t.ok(!service.timer || service.timer._destroyed, 'no re-announcement is left scheduled')
      t.end()
    })
  })
})

// === A service stopped while probing must not be announced when the probe ends ===

const announcementsSent = function (mdns) {
  return mdns.sent.filter(function (s) { return s.respond && s.respond.every(function (r) { return r.ttl > 0 }) })
}

// Calls back once the service's probe has sent its third and last query
const afterLastProbe = function (server, cb) {
  const timer = setInterval(function () {
    if (server.mdns.sent.filter(function (s) { return s.query }).length < 3) return
    clearInterval(timer)
    cb()
  }, 5)
}

tape('Registry does not announce a service stopped during the last wait of its probe', function (t) {
  keepAlive(t)
  const Registry = require('../lib/Registry.js')
  const server = recordingNetwork()
  const service = new Registry(server).publish({ name: 'Ghost', type: 'hap', port: 51826, host: 'me.local' })

  afterLastProbe(server, function () {
    service.stop()
    t.equal(server.mdns.listenerCount('response'), 0, 'the probe stopped listening at once')
    // The probe would have ended 250 ms after its last query
    setTimeout(function () {
      t.deepEqual(announcementsSent(server.mdns), [], 'nothing was announced')
      t.deepEqual(server.registered, [], 'and no records answer for it')
      t.equal(service._addressTimer, undefined, 'nor is its address being watched')
      t.end()
    }, 400)
  })
})

tape('Registry announces once when a service is stopped and started again mid-probe', function (t) {
  keepAlive(t)
  const Registry = require('../lib/Registry.js')
  const server = recordingNetwork()
  const service = new Registry(server).publish({ name: 'Twice', type: 'hap', port: 51826, host: 'me.local' })
  service.stop()
  service.start()

  service.on('up', function () {
    // Long enough for a second, left-over probe to have finished as well
    setTimeout(function () {
      t.equal(announcementsSent(server.mdns).length, 1, 'one probe, one announcement')
      service.stop()
      t.end()
    }, 400)
  })
})

// === A stopped service's TXT record must be withdrawn like the rest ===

tape('isSameRecord matches a TXT record whether its data is text or bytes', function (t) {
  const built = { name: 'Foo._hap._tcp.local', type: 'TXT', ttl: 4500, data: ['a=b', 'c=d'] }
  const sent = { name: 'Foo._hap._tcp.local', type: 'TXT', ttl: 4500, data: [Buffer.from('a=b'), Buffer.from('c=d')] }
  t.equal(helpers.isSameRecord(built)(sent), true, 'text against bytes')
  t.equal(helpers.isSameRecord(sent)(built), true, 'bytes against text')
  t.equal(helpers.isSameRecord(built)({ name: built.name, type: 'TXT', data: [Buffer.from('a=b'), Buffer.from('c=x')] }), false, 'different data still differs')
  t.equal(helpers.isSameRecord(built)({ name: built.name, type: 'TXT', data: [Buffer.from('a=b')] }), false, 'as does a different number of entries')
  t.end()
})

tape('Server answers for none of a service\'s records once it has stopped', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })
    const service = bonjour.publish({ name: 'Leftover', type: 'hap', port: 51826, host: 'me.local', probe: false, txt: { a: 'b' } })
    service.on('up', function () {
      const registry = bonjour._server.registry
      t.equal(registry.TXT.length, 1, 'precondition: the TXT record is registered')
      // Sending the announcement turned the stored TXT data from text into bytes
      service.stop(function () {
        const left = Object.keys(registry).filter(function (type) { return registry[type].length > 0 })
        t.deepEqual(left, [], 'every record type is empty')
        bonjour.destroy(function () { t.end() })
      })
    })
  })
})

// === Names from the network that match built-in object properties ===

// A browser on a stand-in network that sends nothing
const quietBrowser = function (opts) {
  const Browser = require('../lib/Browser.js')
  const EventEmitter = require('events').EventEmitter
  const mdns = new EventEmitter()
  mdns.query = function () {}
  const browser = new Browser(mdns, opts)
  browser.mdns = mdns
  return browser
}

tape('Browser survives services and hosts named like built-in object properties', function (t) {
  const browser = quietBrowser({ type: 'hap' })
  t.teardown(function () {
    browser.stop()
    // Left behind only when the fix is missing: do not let it leak into other tests
    delete Object.prototype['5.6.7.8']
    delete Object['1.2.3.4']
  })

  const packet = {
    answers: [
      { type: 'PTR', name: '_hap._tcp.local', ttl: 4500, data: 'Real._hap._tcp.local' },
      { type: 'PTR', name: '_hap._tcp.local', ttl: 4500, data: '__proto__' },
      { type: 'PTR', name: '_hap._tcp.local', ttl: 4500, data: 'constructor' }
    ],
    additionals: [
      { type: 'SRV', name: 'Real._hap._tcp.local', ttl: 120, data: { port: 51826, target: 'constructor' } },
      { type: 'A', name: 'constructor', ttl: 120, data: '1.2.3.4' },
      { type: 'A', name: '__proto__', ttl: 120, data: '5.6.7.8' }
    ]
  }

  t.doesNotThrow(function () { browser.mdns.emit('response', packet, {}) }, 'the packet does not crash the browser')
  t.deepEqual(Object.keys(Object.prototype), [], 'nothing was written onto Object.prototype')
  t.deepEqual(Object.keys(Object), [], 'nor onto Object')
  t.deepEqual(browser.services.map(function (s) { return s.fqdn }), ['Real._hap._tcp.local'], 'and the real service was found')
  t.deepEqual(browser._cachedAddresses('constructor'), ['1.2.3.4'], 'with its oddly named host\'s address remembered')
  t.end()
})

tape('TXT decoding keeps keys named like built-in object properties', function (t) {
  const decode = require('../lib/utils/txtDecoder')().decodeBlocks
  const txt = decode([Buffer.from('constructor=a'), Buffer.from('__proto__=b'), Buffer.from('toString'), Buffer.from('c=d')])

  t.deepEqual(Object.keys(txt).sort(), ['__proto__', 'c', 'constructor', 'tostring'], 'no key was dropped')
  t.equal(txt.constructor, 'a')
  t.equal(Object.getOwnPropertyDescriptor(txt, '__proto__').value, 'b')
  t.equal(Object.getPrototypeOf(txt), Object.prototype, 'and the result is still a plain object')

  const binary = require('../lib/utils/txtDecoder')({ binary: true }).decodeBlocks([Buffer.from('__proto__=b')])
  t.equal(Object.getPrototypeOf(binary), Object.prototype, 'also when values are kept as bytes')
  t.end()
})

// === Services must still expire after the browser is stopped and started ===

const shortLivedService = function (ttl) {
  return {
    answers: [{ type: 'PTR', name: '_hap._tcp.local', ttl, data: 'Brief._hap._tcp.local' }],
    additionals: [
      { type: 'SRV', name: 'Brief._hap._tcp.local', ttl: 120, data: { port: 51826, target: 'brief.local' } },
      { type: 'A', name: 'brief.local', ttl: 120, data: '1.2.3.4' }
    ]
  }
}

tape('Browser drops a vanished service after being stopped and started again', function (t) {
  keepAlive(t)
  const browser = quietBrowser({ type: 'hap' })
  t.teardown(function () { browser.stop() })
  const downs = []
  browser.on('down', function (service) { downs.push(service.fqdn) })

  browser.mdns.emit('response', shortLivedService(1), {})
  t.equal(browser.services.length, 1, 'precondition: the service was found')

  browser.stop()
  browser.start()

  // The service said it would last 1 second, and never answers again
  setTimeout(function () {
    t.deepEqual(downs, ['Brief._hap._tcp.local'], 'it was reported down when its time ran out')
    t.equal(browser.services.length, 0, 'and left the list')
    t.end()
  }, 1200)
})

tape('Browser drops at once, on start, a service that ran out while it was stopped', function (t) {
  keepAlive(t)
  const browser = quietBrowser({ type: 'hap' })
  t.teardown(function () { browser.stop() })

  browser.mdns.emit('response', shortLivedService(1), {})
  browser.stop()

  setTimeout(function () {
    t.equal(browser.services.length, 1, 'still listed while stopped')
    browser.start()
    setTimeout(function () {
      t.equal(browser.services.length, 0, 'gone straight after the start')
      t.end()
    }, 50)
  }, 1100)
})

// === Values too long for DNS are refused, not sent as unreadable packets ===

tape('Service refuses a name or host with a part longer than 63 bytes', function (t) {
  const opts = function (extra) { return Object.assign({ name: 'Fine', type: 'hap', port: 51826, host: 'me.local' }, extra) }

  t.throws(function () { new Service(opts({ name: 'x'.repeat(64) })) }, /name ".*" is longer than 63 bytes/, 'a 64 byte name') // eslint-disable-line no-new
  // 32 two-byte characters: 32 long as text, but 64 bytes on the wire
  t.throws(function () { new Service(opts({ name: 'é'.repeat(32) })) }, /longer than 63 bytes/, 'counted in bytes, not characters') // eslint-disable-line no-new
  t.throws(function () { new Service(opts({ host: 'x'.repeat(64) + '.local' })) }, /host ".*" is longer than 63 bytes/, 'a 64 byte host part') // eslint-disable-line no-new

  t.doesNotThrow(function () { new Service(opts({ name: 'x'.repeat(63) })) }, 'a 63 byte name is fine') // eslint-disable-line no-new
  t.doesNotThrow(function () { new Service(opts({ host: 'a'.repeat(40) + '.' + 'b'.repeat(40) + '.local' })) }, 'the limit is for each part, not the whole host') // eslint-disable-line no-new
  t.end()
})

tape('Service refuses a TXT entry longer than 255 bytes', function (t) {
  const opts = { name: 'Fine', type: 'hap', port: 51826, host: 'me.local', txt: { ok: 'yes' } }

  t.throws(function () { new Service(Object.assign({}, opts, { txt: { big: 'v'.repeat(252) } })) }, /TXT entry "big" is longer than 255 bytes/, 'at publish: "big=" plus 252 is 256') // eslint-disable-line no-new
  t.doesNotThrow(function () { new Service(Object.assign({}, opts, { txt: { big: 'v'.repeat(251) } })) }, 'exactly 255 bytes is fine') // eslint-disable-line no-new

  const service = new Service(opts)
  t.throws(function () { service.updateTxt({ big: 'v'.repeat(300) }) }, /longer than 255 bytes/, 'and at updateTxt')
  t.deepEqual(service.txt, { ok: 'yes' }, 'which leaves the old TXT in place')
  t.end()
})

tape('Service sends an empty TXT record as a single zero byte', function (t) {
  const dnsPacket = require('dns-packet')
  const service = new Service({ name: 'Bare', type: 'hap', port: 51826, host: 'me.local' })
  const sent = dnsPacket.decode(dnsPacket.encode({ type: 'response', answers: [service._rrTxt()] })).answers[0]

  t.deepEqual(sent.data, [Buffer.alloc(0)], 'one entry, zero bytes long')
  t.deepEqual(require('../lib/utils/txtDecoder')().decodeBlocks(sent.data), {}, 'which still reads back as no TXT data')
  t.end()
})

// === Known-answer suppression has to work for SRV records too ===

tape('Server leaves out an SRV answer the querier already holds', function (t) {
  const dnsPacket = require('dns-packet')
  const Server = require('../lib/Server.js')
  const server = Object.create(Server.prototype)
  server.registry = {}
  const srv = { name: 'Foo._hap._tcp.local', type: 'SRV', ttl: 120, flush: true, data: { port: 51826, target: 'me.local' } }
  server.register(srv)
  const question = { name: srv.name, type: 'SRV' }

  // The record as a querier holds it: read off the network, with priority and weight
  const held = function (record) {
    return dnsPacket.decode(dnsPacket.encode({ type: 'response', answers: [record] })).answers
  }

  t.ok(server._answer(question, []), 'precondition: answered when the querier holds nothing')
  t.equal(server._answer(question, held(srv)), undefined, 'left out when the querier holds it')
  t.ok(server._answer(question, held(Object.assign({}, srv, { data: { port: 1, target: 'me.local' } }))), 'still sent when the held one has another port')
  t.ok(server._answer(question, held(Object.assign({}, srv, { data: { port: 51826, target: 'other.local' } }))), 'or another host')
  t.ok(server._answer(question, held(Object.assign({}, srv, { data: { port: 51826, target: 'me.local', priority: 5 } }))), 'or another priority')
  t.end()
})

// === A network error nobody listens for is logged, not thrown ===

tape('Bonjour logs a network error when there is no error listener', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })
    const warn = console.warn
    const warnings = []
    console.warn = function () { warnings.push(Array.prototype.join.call(arguments, ' ')) }
    t.teardown(function () { console.warn = warn })

    t.doesNotThrow(function () { bonjour._server.emit('error', new Error('socket trouble')) }, 'not thrown')
    console.warn = warn
    t.deepEqual(warnings, ['@homebridge/bonjour: socket trouble'], 'logged once, with the library name')
    bonjour.destroy(function () { t.end() })
  })
})

// === A goodbye heard while probing does not mean the name is taken ===

tape('Prober does not take a goodbye for the name as a clash', function (t) {
  keepAlive(t)
  const Registry = require('../lib/Registry.js')
  const server = clashNetwork()
  const query = server.mdns.query
  // The old owner of the name (this service before a restart) is saying goodbye
  server.mdns.query = function (name, type, cb) {
    query(name, type, function () {
      if (cb) cb()
      server.mdns.emit('response', { answers: [{ type: 'SRV', name, ttl: 0, data: { port: 9, target: 'me.local' } }], additionals: [] })
    })
  }
  const service = new Registry(server).publish({ name: 'Restarted', type: 'hap', port: 51826, host: 'me.local' })
  service.on('error', function (err) {
    t.fail('refused its own name: ' + err.message)
    t.end()
  })
  service.on('up', function () {
    t.pass('the service was announced')
    service.stop()
    t.end()
  })
})

// === Stopping withdraws what was announced, also after a change of address ===

tape('Registry withdraws the address that was announced, not the one the host has now', function (t) {
  watchedService(t, function (service, server) {
    const announced = service.packet
    // The address changes, and the service stops before the next address check
    withAddress('192.168.1.77', function () { service.stop() })

    const goodbye = goodbyesSent(server.mdns)[0].respond
    const addresses = function (records) {
      return records.filter(function (r) { return r.type === 'A' }).map(function (r) { return r.data })
    }
    t.deepEqual(addresses(goodbye), ['192.168.1.5'], 'the goodbye names the announced address')
    t.deepEqual(addresses(server.unregistered[server.unregistered.length - 1]), ['192.168.1.5'], 'which is no longer answered for')
    t.ok(announced.every(function (r) { return r.ttl > 0 }), 'the announced records themselves are left as they were')
    t.end()
  })
})

tape('Service started again after a stop announces the address the host has now', function (t) {
  watchedService(t, function (service, server) {
    service.stop(function () {
      withAddress('192.168.1.77', function () { service.start() })
      const announced = announcedAddresses(server)
      t.deepEqual(announced[announced.length - 1], ['192.168.1.77'], 'the new address, not the one from before the stop')
      service.stop()
      t.end()
    })
  })
})

// === A silent TXT update keeps the re-announcements still to come ===

tape('Service keeps its re-announcement schedule after a silent TXT update', function (t) {
  keepAlive(t)
  const Registry = require('../lib/Registry.js')
  const server = recordingNetwork()
  const service = new Registry(server).publish({ name: 'Quiet', type: 'hap', port: 51826, host: 'me.local', probe: false })
  service.once('up', function () {
    setImmediate(function () {
      const sent = server.mdns.sent.length
      const timer = service.timer
      service.updateTxt({ a: '1' }, true)

      t.equal(server.mdns.sent.length, sent, 'nothing was sent')
      const registered = server.registered[server.registered.length - 1]
      t.deepEqual(registered.find(function (r) { return r.type === 'TXT' }).data, ['a=1'], 'the new TXT is answered for')
      t.equal(service.timer, timer, 'the next re-announcement is the one already planned')
      t.equal(timer._destroyed, false, 'and it was not cancelled')
      t.equal(service.delay, 3000, 'at the same point of the schedule')

      // That re-announcement carries the new TXT
      service._emitAnnounce()
      const last = server.mdns.sent[server.mdns.sent.length - 1].respond
      t.deepEqual(last.find(function (r) { return r.type === 'TXT' }).data, ['a=1'], 'and will send the new TXT')
      service.stop()
      t.end()
    })
  })
})

// === The default host name can be looked up over mDNS ===

tape('Service adds .local to a default host name that has no domain', function (t) {
  const os = require('os')
  const real = os.hostname
  t.teardown(function () { os.hostname = real })
  const hostFor = function (hostname, opts) {
    os.hostname = function () { return hostname }
    return new Service(Object.assign({ name: 'Host', type: 'hap', port: 51826 }, opts)).host
  }

  t.equal(hostFor('raspberrypi'), 'raspberrypi.local', 'a bare machine name gets .local')
  t.equal(hostFor('Bens-Mac.local'), 'Bens-Mac.local', 'a .local name is kept')
  t.equal(hostFor('server.example.com'), 'server.example.com', 'as is a name with another domain')
  t.equal(hostFor('raspberrypi', { host: 'given' }), 'given', 'and a host passed in is never changed')
  t.end()
})

// === Subtypes given to publish() are advertised ===

tape('Service advertises a pointer for each of its subtypes', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })
    const service = bonjour.publish({ name: 'Printer', type: 'http', port: 631, host: 'me.local', probe: false, subtypes: ['printer', '_colour'] })
    service.on('up', function () {
      const server = bonjour._server
      const reply = server._answer({ name: '_printer._sub._http._tcp.local', type: 'PTR' }, [])
      t.ok(reply, 'a browser asking for the subtype gets an answer')
      t.deepEqual(reply.answers.map(function (r) { return r.data }), ['Printer._http._tcp.local'], 'pointing at the service')
      t.ok(reply.additionals.some(function (r) { return r.type === 'SRV' }), 'with its details alongside')
      t.ok(server._answer({ name: '_colour._sub._http._tcp.local', type: 'PTR' }, []), 'a subtype given with its underscore works too')

      service.stop(function () {
        t.equal(server._answer({ name: '_printer._sub._http._tcp.local', type: 'PTR' }, []), undefined, 'and it is withdrawn on stop')
        bonjour.destroy(function () { t.end() })
      })
    })
  })
})

tape('Service refuses a subtype longer than 63 bytes', function (t) {
  t.throws(function () {
    return new Service({ name: 'Printer', type: 'http', port: 631, subtypes: ['x'.repeat(64)] })
  }, /Service subtype ".*" is longer than 63 bytes/)
  t.end()
})

// === A one-shot lookup is only answered when it comes from a local network ===

tape('Server does not reply to a one-shot lookup from outside its own networks', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })
    const server = bonjour._server
    server.register({ name: 'host.local', type: 'A', ttl: 120, flush: true, data: '192.168.1.5' })

    const sent = []
    server.mdns.respond = function (pkt, rinfo) { sent.push({ pkt, rinfo }) }
    const ask = function (address, port) {
      sent.length = 0
      withAddress('192.168.1.5', function () {
        server._respondToQuery({ id: 1, questions: [{ name: 'host.local', type: 'A' }] }, { address, port })
      })
      return sent.length
    }

    t.equal(ask('203.0.113.9', 40000), 0, 'a source address from elsewhere gets nothing')
    t.equal(ask('192.168.2.9', 40000), 0, 'nor one on a neighbouring network')
    t.equal(ask('not an address', 40000), 0, 'nor something that is not an address')
    t.equal(ask('192.168.1.99', 40000), 1, 'an asker on the same network is still answered')
    t.equal(ask('203.0.113.9', p), 1, 'and a normal multicast query is answered as before')
    bonjour.destroy(function () { t.end() })
  })
})

// === The service enumeration record is safe with several services ===

tape('Services of one type share the enumeration record until the last one stops', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })
    const server = bonjour._server
    const opts = { type: 'hap', port: 51826, host: 'me.local', probe: false, addUnsafeServiceEnumerationRecord: true }
    const first = bonjour.publish(Object.assign({ name: 'First' }, opts))
    const second = bonjour.publish(Object.assign({ name: 'Second' }, opts))
    const listed = function () {
      const reply = server._answer({ name: '_services._dns-sd._udp.local', type: 'PTR' }, [])
      return reply ? reply.answers.map(function (r) { return r.data }) : []
    }

    second.on('up', function () {
      t.deepEqual(listed(), ['_hap._tcp.local'], 'precondition: the type is listed once')

      const goodbyes = []
      const respond = server.mdns.respond
      server.mdns.respond = function (packet, cb) {
        goodbyes.push(packet)
        return respond.apply(server.mdns, arguments)
      }
      first.stop(function () {
        t.deepEqual(listed(), ['_hap._tcp.local'], 'still listed while the second service is up')
        t.notOk(goodbyes[0].some(function (r) { return r.name === '_services._dns-sd._udp.local' }), 'and the first one\'s goodbye leaves it alone')
        second.stop(function () {
          t.deepEqual(listed(), [], 'gone once the last service of the type stops')
          bonjour.destroy(function () { t.end() })
        })
      })
    })
  })
})

// === destroy() stops the browsers too ===

tape('Bonjour.destroy() stops the browsers made with find()', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })
    const mdns = bonjour._server.mdns
    const browser = bonjour.find({ type: 'hap' })
    // eslint-disable-next-line array-callback-return
    const shorthand = bonjour.find(function () {})
    const stopped = bonjour.find({ type: 'http' })
    stopped.stop()
    bonjour.findOne({ type: 'ipp' })
    browser._mdns.emit('response', shortLivedService(60), {})
    t.equal(mdns.listenerCount('response'), 3, 'precondition: three browsers are listening')

    bonjour.destroy(function () {
      t.equal(mdns.listenerCount('response'), 0, 'none is listening afterwards')
      t.equal(Object.keys(browser._expiryTimers).length, 0, 'and their timers are cancelled')
      t.equal(bonjour._browsers.size, 0, 'nothing is kept of them')
      t.equal(shorthand._onresponse, null)
      t.end()
    })
  })
})

tape('Bonjour forgets a browser once it is stopped', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })
    const browser = bonjour.find({ type: 'hap' })
    browser.stop()
    t.equal(bonjour._browsers.size, 0, 'a stopped browser is not held on to')
    browser.start()
    t.equal(bonjour._browsers.size, 1, 'and is known again when started')
    bonjour.destroy(function () { t.end() })
  })
})

// === A destroyed instance says so, instead of quietly doing nothing ===

tape('Bonjour refuses to publish or find after destroy()', function (t) {
  port(function (p) {
    const bonjour = Bonjour({ ip: '127.0.0.1', port: p, multicast: false })
    bonjour.destroy(function () {
      t.throws(function () { bonjour.publish({ name: 'Late', type: 'hap', port: 51826 }) }, /Cannot publish on a destroyed Bonjour instance/)
      t.throws(function () { bonjour.find({ type: 'hap' }) }, /Cannot find on a destroyed Bonjour instance/)
      t.throws(function () { bonjour.findOne({ type: 'hap' }) }, /Cannot find on a destroyed Bonjour instance/)
      t.doesNotThrow(function () { bonjour.unpublishAll() }, 'unpublishAll() is still harmless')
      t.doesNotThrow(function () { bonjour.destroy() }, 'as is a second destroy()')
      t.end()
    })
  })
})

// === One service, however its name is cased ===

tape('Browser lists a service once when it is announced again in other casing', function (t) {
  const browser = quietBrowser({ type: 'hap' })
  t.teardown(function () { browser.stop() })
  const ups = []
  browser.on('up', function (service) { ups.push(service.fqdn) })

  const packet = shortLivedService(60)
  browser.mdns.emit('response', packet, {})
  const shouted = JSON.parse(JSON.stringify(packet).replace(/Brief\._hap/g, 'BRIEF._hap'))
  browser.mdns.emit('response', shouted, {})

  t.deepEqual(ups, ['Brief._hap._tcp.local'], 'up fired once')
  t.equal(browser.services.length, 1, 'and the list holds it once')
  t.end()
})

// === Expiry timers belong to the services in the list ===

tape('Browser sets no expiry timers for a PTR that never became a service', function (t) {
  const browser = quietBrowser({ type: 'hap' })
  t.teardown(function () { browser.stop() })

  const packet = shortLivedService(60)
  packet.answers.push({ type: 'PTR', name: '_hap._tcp.local', ttl: 60, data: 'Ghost._hap._tcp.local' })
  browser.mdns.emit('response', packet, {})

  t.deepEqual(Object.keys(browser._expiryTimers), ['brief._hap._tcp.local'], 'only the listed service has timers')
  t.deepEqual(Object.keys(browser._expiries), ['brief._hap._tcp.local'])
  t.end()
})

tape('Browser restarts a listed service\'s clock from a PTR that comes alone', function (t) {
  const browser = quietBrowser({ type: 'hap' })
  t.teardown(function () { browser.stop() })

  browser.mdns.emit('response', shortLivedService(1), {})
  t.equal(browser._expiries['brief._hap._tcp.local'].ms, 1000, 'precondition: due in 1 second')

  // The answer to a re-query can hold the PTR only: the asker already has the rest
  browser.mdns.emit('response', { answers: shortLivedService(60).answers, additionals: [] }, {})
  t.equal(browser._expiries['brief._hap._tcp.local'].ms, 60000, 'now due in 60 seconds')
  t.end()
})

// === A long-running browser forgets what it no longer needs ===

tape('Browser forgets expired addresses, finished lookups and old re-asks', function (t) {
  const browser = quietBrowser({ type: 'hap' })
  const realNow = Date.now
  let now = realNow()
  Date.now = function () { return now }
  t.teardown(function () {
    Date.now = realNow
    browser.stop()
  })
  const address = function (host, ttl) {
    return { answers: [{ type: 'A', name: host, ttl, data: '1.2.3.4' }], additionals: [] }
  }

  browser.mdns.emit('response', address('gone.local', 10), {})
  browser.mdns.emit('response', address('staying.local', 4500), {})
  browser._queryAddresses('nobody.local')
  browser._requery('_hap._tcp.local', 1000)

  // Two minutes on, any packet at all arrives
  now += 120 * 1000
  browser.mdns.emit('response', address('other.local', 120), {})

  t.deepEqual(Object.keys(browser._addressCache).sort(), ['other.local', 'staying.local'], 'the address that ran out is forgotten')
  t.deepEqual(Object.keys(browser._addressQueries), [], 'as is the lookup for a host no listed service uses')
  t.deepEqual(Object.keys(browser._lastQueried), [], 'and the old re-ask')
  t.end()
})

tape('Browser keeps no empty entry for a goodbye from a host it never heard of', function (t) {
  const browser = quietBrowser({ type: 'hap' })
  t.teardown(function () { browser.stop() })
  browser.mdns.emit('response', { answers: [{ type: 'A', name: 'stranger.local', ttl: 0, data: '1.2.3.4' }], additionals: [] }, {})
  t.deepEqual(Object.keys(browser._addressCache), [])
  t.end()
})

// === A name check that found a clash must not go on to announce the name ===

tape('Registry does not announce a name found taken while the last probe was being sent', function (t) {
  keepAlive(t)
  const Registry = require('../lib/Registry.js')
  const server = recordingNetwork()
  let queries = 0
  server.mdns.query = function (name, type, cb) {
    queries++
    server.mdns.sent.push({ query: name })
    setImmediate(function () {
      // Another device's answer to the last probe is read before the send of
      // that probe is confirmed
      if (queries === 3) {
        server.mdns.emit('response', { answers: [{ type: 'SRV', name, ttl: 120, data: { port: 9, target: 'other.local' } }], additionals: [] })
      }
      if (cb) cb()
    })
  }
  const service = new Registry(server).publish({ name: 'Taken', type: 'hap', port: 51826, host: 'me.local' })
  service.on('error', function () {
    // The probe used to report again, "name free", 250 ms after the clash
    setTimeout(function () {
      t.deepEqual(announcementsSent(server.mdns), [], 'nothing was announced')
      t.deepEqual(server.registered, [], 'and no records answer for it')
      t.equal(service._addressTimer, undefined, 'nor is its address being watched')
      t.end()
    }, 400)
  })
})

// === A browser stopped from its own listener does nothing more ===

tape('Browser stopped from its up listener sets no timers and lists nothing more', function (t) {
  const browser = quietBrowser({ type: 'hap' })
  const queries = []
  browser.mdns.query = function (name) { queries.push(name) }
  const ups = []
  // What findOne() does with the first service it finds
  browser.once('up', function (service) {
    ups.push(service.name)
    browser.stop()
  })
  browser.on('up', function (service) { if (ups.indexOf(service.name) === -1) ups.push(service.name) })

  const service = function (name) {
    return [
      { type: 'PTR', name: '_hap._tcp.local', ttl: 4500, data: name + '._hap._tcp.local' },
      { type: 'SRV', name: name + '._hap._tcp.local', ttl: 120, data: { port: 51826, target: name + '.local' } }
    ]
  }
  browser.mdns.emit('response', { answers: service('First').concat(service('Second')), additionals: [] }, {})

  t.deepEqual(ups, ['First'], 'no service came up after the stop')
  t.deepEqual(Object.keys(browser._expiryTimers), [], 'no expiry timers were set, to ask again an hour later')
  t.deepEqual(queries, [], 'and nothing was asked of the network')
  t.end()
})

// === A stop and start while the first announcement is going out ===

tape('Service stopped and started again during its first announcement comes up once, after its new name check', function (t) {
  keepAlive(t)
  const Registry = require('../lib/Registry.js')
  const server = recordingNetwork()
  const service = new Registry(server).publish({ name: 'Quick', type: 'hap', port: 51826, host: 'me.local' })
  const announce = service.announce
  let restarted = false
  service.announce = function (silent) {
    announce.call(this, silent)
    if (restarted) return
    restarted = true
    // The send of the first announcement is not confirmed yet
    this.stop()
    this.start()
  }

  const ups = []
  service.on('up', function () { ups.push(service._prober ? 'still probing' : 'probed') })
  // Two probes of up to 1 s each, and the announcements after them
  setTimeout(function () {
    t.deepEqual(ups, ['probed'], 'one up, once the new name check had passed')
    t.equal(service.published, true, 'and the service counts as published')
    service.stop()
    t.end()
  }, 2500)
})
