import { useCallback, useEffect, useState } from 'react'
import { api, ApiError } from './api'
import type { Me, Rules } from './types'
import Login from './screens/Login'
import ProfileSetup from './screens/ProfileSetup'
import CharacterCreate from './screens/CharacterCreate'
import Main from './screens/Main'

// Routing is just "what does the logged-in user still need to do":
// login -> profile (name + colour) -> character creation (players) -> main board.
export default function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined)
  const [rules, setRules] = useState<Rules | null>(null)

  const refreshMe = useCallback(async () => {
    try {
      setMe(await api.me())
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setMe(null)
      else throw e
    }
  }, [])

  useEffect(() => {
    refreshMe()
    api.rules().then(setRules)
  }, [refreshMe])

  const logout = async () => {
    await api.logout()
    setMe(null)
  }

  if (me === undefined || !rules) return <div className="screen screen-loading">loading…</div>
  if (me === null) return <Login onLogin={setMe} />
  if (me.needs_profile) return <ProfileSetup me={me} onDone={setMe} onLogout={logout} />
  if (me.needs_character) return <CharacterCreate me={me} rules={rules} onDone={refreshMe} onLogout={logout} />
  return <Main me={me} rules={rules} onMeChange={setMe} onLogout={logout} />
}
