import { useEffect, useRef } from 'react'
import { io, type Socket } from 'socket.io-client'

// Server -> client push only; all writes go through the REST API.
export type Handlers = Record<string, (data: any) => void> // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * Connects while mounted. ``onConnect`` runs on every (re)connect so callers can refetch.
 * ``onRejected`` runs when the server drops or refuses us (token re-issued, user deleted) —
 * the socket won't reconnect by itself then.
 */
export function useSocket(handlers: Handlers, onConnect: () => void, onRejected?: () => void) {
  const ref = useRef({ handlers, onConnect, onRejected })
  ref.current = { handlers, onConnect, onRejected }

  useEffect(() => {
    const socket: Socket = io({ path: '/socket.io', withCredentials: true })
    socket.on('connect', () => ref.current.onConnect())
    socket.on('disconnect', (reason) => {
      if (reason === 'io server disconnect') ref.current.onRejected?.()
    })
    socket.on('connect_error', () => {
      if (!socket.active) ref.current.onRejected?.()
    })
    socket.onAny((event: string, data: unknown) => ref.current.handlers[event]?.(data))
    return () => {
      socket.disconnect()
    }
  }, [])
}
