// Copyright 2024 Tether Operations Limited
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

'use strict'

import http from 'node:http'

import { describe, it, expect, beforeEach, afterEach } from '@jest/globals'

import { createSolanaRpc } from '@solana/rpc'

import WalletAccountReadOnlySolana from '../src/wallet-account-read-only-solana.js'

const TEST_ADDRESS = 'HmWPZeFgxZAJQYgwh5ipYwjbVTh4FSWRDzVsPdKwbmPj'

/** Starts a local rpc server; `handler` returns the http status and the json-rpc reply for each request. */
async function startServer (handler) {
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
      const request = JSON.parse(body)
      server.requests.push(request.method)
      const { status = 200, reply } = handler(request)
      res.statusCode = status
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ jsonrpc: '2.0', id: request.id, ...reply }))
    })
  })
  server.requests = []
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  server.url = `http://127.0.0.1:${server.address().port}`
  return server
}

/** Returns the url of a local port that nothing listens on, so connections to it are refused. */
async function getDeadUrl () {
  const server = http.createServer()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  await new Promise((resolve) => server.close(resolve))
  return `http://127.0.0.1:${port}`
}

const ok = (result) => () => ({ reply: { result } })
const unavailable = () => ({ status: 503, reply: { error: { code: -32000, message: 'busy' } } })
const rpcError = () => ({ reply: { error: { code: -32602, message: 'Invalid params' } } })

describe('Failover rpc', () => {
  let servers, deadUrl

  const start = async (handler) => {
    const server = await startServer(handler)
    servers.push(server)
    return server
  }

  beforeEach(async () => {
    servers = []
    deadUrl = await getDeadUrl()
  })

  afterEach(async () => {
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))))
  })

  describe('reads', () => {
    it('should fail over to the next url when the connection is refused', async () => {
      const live = await start(ok(12345))
      const rpc = WalletAccountReadOnlySolana._buildRpc({ provider: [deadUrl, live.url] })

      expect(await rpc.getSlot().send()).toBe(12345n)
      expect(live.requests).toEqual(['getSlot'])
    })

    it('should fail over to the next url on an http error status', async () => {
      const busy = await start(unavailable)
      const live = await start(ok(12345))
      const rpc = WalletAccountReadOnlySolana._buildRpc({ provider: [busy.url, live.url] })

      expect(await rpc.getSlot().send()).toBe(12345n)
      expect(busy.requests).toEqual(['getSlot'])
      expect(live.requests).toEqual(['getSlot'])
    })

    it('should keep using the provider that answered for the next calls', async () => {
      const busy = await start(unavailable)
      const live = await start(ok(12345))
      const rpc = WalletAccountReadOnlySolana._buildRpc({ provider: [busy.url, live.url] })

      await rpc.getSlot().send()
      await rpc.getSlot().send()

      expect(busy.requests).toEqual(['getSlot'])
      expect(live.requests).toEqual(['getSlot', 'getSlot'])
    })

    it('should not fail over on a json-rpc error returned by the node', async () => {
      const failing = await start(rpcError)
      const live = await start(ok(12345))
      const rpc = WalletAccountReadOnlySolana._buildRpc({ provider: [failing.url, live.url] })

      await expect(rpc.getSlot().send()).rejects.toThrow('Invalid params')
      expect(live.requests).toEqual([])
    })

    it('should not fail over when the request is aborted', async () => {
      const live = await start(ok(12345))
      const rpc = WalletAccountReadOnlySolana._buildRpc({ provider: [deadUrl, live.url] })

      const controller = new AbortController()
      controller.abort()

      await expect(rpc.getSlot().send({ abortSignal: controller.signal })).rejects.toThrow()
      expect(live.requests).toEqual([])
    })

    it('should fail over between already-built clients', async () => {
      const live = await start(ok(12345))
      const rpc = WalletAccountReadOnlySolana._buildRpc({ provider: [createSolanaRpc(deadUrl), createSolanaRpc(live.url)] })

      expect(await rpc.getSlot().send()).toBe(12345n)
    })

    it('should throw the last error after 1 + retries attempts when every provider fails', async () => {
      const busy = await start(unavailable)
      const rpc = WalletAccountReadOnlySolana._buildRpc({ provider: [busy.url, deadUrl], retries: 2 })

      await expect(rpc.getSlot().send()).rejects.toThrow()
      expect(busy.requests).toEqual(['getSlot', 'getSlot'])
    })

    it('should fail over the reads of a wallet account', async () => {
      const live = await start(ok({ context: { slot: 1 }, value: 1_000_000 }))
      const account = new WalletAccountReadOnlySolana(TEST_ADDRESS, { provider: [deadUrl, live.url] })

      expect(await account.getBalance()).toBe(1_000_000n)
      expect(live.requests).toEqual(['getBalance'])
    })
  })

  describe('broadcasts', () => {
    const TRANSACTION = 'AQ=='

    it('should fail over to the next url when the connection is refused', async () => {
      const live = await start(ok('signature'))
      const rpc = WalletAccountReadOnlySolana._buildRpc({ provider: [deadUrl, live.url] })

      expect(await rpc.sendTransaction(TRANSACTION, { encoding: 'base64' }).send()).toBe('signature')
      expect(live.requests).toEqual(['sendTransaction'])
    })

    it('should not fail over once the request reached a node', async () => {
      const busy = await start(unavailable)
      const live = await start(ok('signature'))
      const rpc = WalletAccountReadOnlySolana._buildRpc({ provider: [busy.url, live.url] })

      await expect(rpc.sendTransaction(TRANSACTION, { encoding: 'base64' }).send()).rejects.toThrow()
      expect(busy.requests).toEqual(['sendTransaction'])
      expect(live.requests).toEqual([])
    })

    it('should throw when every provider refuses the connection', async () => {
      const rpc = WalletAccountReadOnlySolana._buildRpc({ provider: [deadUrl, deadUrl] })

      await expect(rpc.sendTransaction(TRANSACTION, { encoding: 'base64' }).send()).rejects.toThrow('fetch failed')
    })
  })
})
