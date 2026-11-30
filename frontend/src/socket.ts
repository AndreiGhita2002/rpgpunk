import { useEffect, useRef } from 'react'
import { io, type Socket } from 'socket.io-client'

// Server -> client push only; all writes go through the REST API.
export type Handlers = Record<string, (data: any) => void> // eslint-disable-line @typescript-eslint/no-explicit-any

/** Connects while mounted. ``onConnect`` runs on every (re)connect so callers can refetch. */
export function useSocket(handlers: Handlers, onConnect: () => void) {
  const ref = useRef({ handlers, onConnect })
  ref.current = { handlers, onConnect }

  useEffect(() => {
    const socket: Socket = io({ path: '/socket.io', withCredentials: true })
    socket.on('connect', () => ref.current.onConnect())
    socket.onAny((event: string, data: unknown) => ref.current.handlers[event]?.(data))
    return () => {
      socket.disconnect()
    }
  }, [])
}
