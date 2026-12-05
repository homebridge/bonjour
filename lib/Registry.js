'use strict'

const Service = require('./Service.js')
const Prober = require('./Prober.js')
const helpers = require('./helpers.js')

const Registry = function (server) {
  this._server = server
  this._services = []
}

Registry.prototype = {

  publish: function (opts) {
    opts = opts || {}
    const service = new Service(opts)
    service.on('service-publish', this._onServicePublish.bind(this))
    service.on('service-unpublish', this._onServiceUnpublish.bind(this))
    service.on('service-announce-request', this._onAnnounceRequest.bind(this))
    service.on('service-packet-change', this._onServiceChange.bind(this))
    service.start()
    return service
  },

  unpublishAll: function (cb) {
    this._tearDown(this._services, cb)
    this._services = []
  },

  destroy: function (cb) {
    const services = this._services.slice()
    this._services = []
    this._tearDown(services, () => {
      for (let i = 0; i < services.length; i++) { services[i].destroy() }
      if (cb) cb()
    })
  },

  /**
   * Stop the given services
   *
   * Besides removing a service from the mDNS registry, a "goodbye"
   * message is sent for each service to let the network know about the
   * shutdown.
   */
  _tearDown: function (services, cb) {
    if (!Array.isArray(services)) { services = [services] }

    services = services.filter(function (service) {
      return service._activated // ignore services not currently starting or started
    })

    // Only withdraw what was actually announced. A service still probing has told
    // the network nothing - and when the probe found its name taken, the name
    // belongs to another device, so a goodbye for it would tell everyone listening
    // that the OTHER device's service had gone.
    const records = services.map(function (service) {
      // A service stopped part-way through its probe must not be announced when
      // the probe ends: it went out anyway, and a later stop() no longer withdrew it
      if (service._prober) {
        service._prober.cancel()
        service._prober = null
      }
      const announced = service._announced
      // Withdraw the records that were announced. Building them again here gave
      // the host's addresses of this moment: after a change of address the old
      // address record was never withdrawn, and stayed answered for
      const packet = service.packet || service._records()
      service.deactivate()
      if (!announced) { return [] }
      // Copies, as a sibling service may still be answering with the same record
      return packet.map(function (record) {
        return Object.assign({}, record, { ttl: 0 }) // prepare goodbye message
      })
    }).flat()

    if (records.length === 0) { return this._onTearDownComplete(services, cb) }

    // Every service on the host contributes the SAME A/AAAA records, and the
    // registry deduplicates them, so there is only ever one copy. Removing this
    // service's copy would therefore take the address records away from every
    // sibling still published - and the goodbye below would tell the network
    // those addresses are dead while they are still in use. Matching on rdata
    // does not help here: the records are identical, which is the whole problem.
    // So keep anything a service that is staying up still owns.
    const goingDown = new Set(services)
    const stillOwned = this._services
      .filter(service => !goingDown.has(service) && service._activated)
      .map(service => service.packet || service._records())
      .flat()

    const removable = records.filter(record => !stillOwned.some(helpers.isSameRecord(record)))

    // Nothing left to withdraw, but the services are still down: mark them so
    // and fire the callback, exactly as a completed respond() would have.
    if (removable.length === 0) { return this._onTearDownComplete(services, cb) }

    this._server.unregister(removable)

    this._server.mdns.respond(removable, this._onTearDownComplete.bind(this, services, cb))
  },

  _onTearDownComplete: function (services, cb) {
    for (let i = 0; i < services.length; i++) { services[i].published = false }

    if (cb) { cb.apply(null, Array.prototype.slice.call(arguments, 2)) }
  },

  _onServiceChange: function (oldPackets) {
    this._server.unregister(oldPackets)
  },

  /**
   * Initial service announcement
   *
   * Used to announce new services when they are first registered.
   *
   * Broadcasts right away, then after 3 seconds, 9 seconds, 27 seconds,
   * and so on, up to a maximum interval of one hour.
   */
  _onAnnounceRequest: function (packet, silent, cb) {
    this._server.register(packet)
    if (!silent) {
      this._server.mdns.respond(packet, cb)
    }
  },

  _onServiceUnpublish: function (service, cb) {
    const index = this._services.indexOf(service)

    this._tearDown(service, cb)

    if (index !== -1) { this._services.splice(index, 1) }
  },

  _onServicePublish: function (service) {
    this._services.push(service)

    if (service.probe) {
      service._prober = new Prober(this._server.mdns, service, this._onProbeComplete.bind(this, service))
      service._prober.start()
    } else {
      service.announce()
    }
  },

  _onProbeComplete: function (service, exists) {
    service._prober = null

    if (!exists) { return service.announce() }

    service.stop()

    // An 'error' with no listener throws, and this runs from a network callback,
    // so it took the whole process down - HAP-NodeJS never listens for it
    const err = new Error('Service name "' + service.name + '" is already in use on the network')
    if (service.listenerCount('error') > 0) {
      service.emit('error', err)
    } else {
      console.warn('@homebridge/bonjour:', err.message)
    }
  }

}

module.exports = Registry
