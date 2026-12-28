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

import FailoverProvider from '@tetherto/wdk-failover-provider'

import { isSolanaError, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR } from '@solana/errors'

/** @typedef {ReturnType<typeof import('@solana/rpc').createSolanaRpc>} SolanaRpc */

/**
 * The rpc methods that change the chain's state, which must not be sent to a second node once a first
 * one may have received them: the first node could have forwarded the transaction to the leader, and a
 * second broadcast would then fail (e.g. as already processed) for a transaction that lands.
 *
 * @type {Set<string>}
 */
const BROADCAST_METHODS = new Set(['sendTransaction'])

/**
 * The error codes raised while opening the connection, i.e. before any byte of the request is sent.
 *
 * @type {Set<string>}
 */
const CONNECT_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT'
])

/**
 * Returns the error codes found on an error and on its causes (including the errors of an aggregate error).
 *
 * @param {unknown} error - The error.
 * @returns {string[]} The error codes.
 */
function getErrorCodes (error) {
  const codes = []
  const queue = [error]

  for (let depth = 0; queue.length > 0 && depth < 16; depth++) {
    const current = queue.shift()

    if (!current || typeof current !== 'object') {
      continue
    }

    if (typeof current.code === 'string') {
      codes.push(current.code)
    }

    if (current.cause) {
      queue.push(current.cause)
    }

    if (Array.isArray(current.errors)) {
      queue.push(...current.errors)
    }
  }

  return codes
}

/**
 * Tells whether an error was raised before the request reached the node (e.g. connection refused, dns
 * failure, connect timeout), in which case the request can be sent to another node, broadcasts included.
 *
 * @param {unknown} error - The error.
 * @returns {boolean} True if the request never reached the node.
 */
function isConnectError (error) {
  return getErrorCodes(error).some((code) => CONNECT_ERROR_CODES.has(code))
}

/**
 * Tells whether an error is a transport failure (a network error, or an http error status) rather than an
 * answer of the node (a json-rpc error) or an abort.
 *
 * @param {unknown} error - The error.
 * @param {AbortSignal} [abortSignal] - The abort signal of the request.
 * @returns {boolean} True if the error is a transport failure.
 */
function isTransportError (error, abortSignal) {
  if (abortSignal?.aborted || error?.name === 'AbortError') {
    return false
  }

  if (isSolanaError(error)) {
    return isSolanaError(error, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR)
  }

  // Not an `instanceof Error` check: the errors of `fetch` can come from another realm.
  return Boolean(error) && typeof error === 'object'
}

/**
 * Builds a Solana RPC client that fails over to the next client in the list when a request fails.
 *
 * The clients of `@solana/kit` are lazy: calling a method returns a pending request, and the request is
 * only made by its `send` method, so the failover applies to `send` rather than to the method call.
 *
 * Reads fail over on any transport failure (network errors and http error statuses). Broadcasts
 * (`sendTransaction`) only fail over when the request never reached the node, so that a transaction is
 * never sent to a second node after a first one may have received it. Json-rpc errors returned by a node
 * and aborted requests never fail over.
 *
 * @param {SolanaRpc[]} clients - The rpc clients, in order of preference.
 * @param {number} retries - The number of additional attempts after the first one fails.
 * @returns {SolanaRpc} The rpc client.
 */
export default function createFailoverRpc (clients, retries) {
  /** @type {WeakSet<object>} */
  const retryable = new WeakSet()

  const failoverProvider = new FailoverProvider({
    retries,
    shouldRetryOn: (error) => retryable.has(error)
  })

  for (const client of clients) {
    failoverProvider.addProvider({
      pending: (method, args) => client[method](...args),
      send: async (method, args, options) => {
        try {
          return await client[method](...args).send(options)
        } catch (error) {
          const canRetry = BROADCAST_METHODS.has(method)
            ? isConnectError(error)
            : isTransportError(error, options?.abortSignal)

          if (canRetry && error && typeof error === 'object') {
            retryable.add(error)
          }

          throw error
        }
      }
    })
  }

  const failover = failoverProvider.initialize()

  return new Proxy(clients[0], {
    get: (target, method) => {
      if (typeof target[method] !== 'function') {
        return target[method]
      }

      return (...args) => ({
        reactiveStore: () => failover.pending(method, args).reactiveStore(),
        send: (options) => failover.send(method, args, options)
      })
    }
  })
}
