import { useMemo } from 'react'
import Shell from '../components/Shell'
import { useAuth } from '../contexts/AuthContext'
import ApiService from '../services/api'
import { createApi } from './api'
import Workspace from './Workspace'

export default function SignedInLoans({ client, onNavigate, onExit }) {
  const { admin } = useAuth()
  const api = useMemo(() => createApi(ApiService.baseURL, client?.userId), [client?.userId])
  return (
    <Shell
      loanWorkspace
      adminMode={!!client}
      activeSection="loans"
      onSectionChange={(s) => onNavigate?.(s === 'dashboard' ? '/' : '/' + s)}
      userName={client?.clientName}
      adminUserName={admin?.name || admin?.username}
      onBack={onExit}
    >
      <Workspace api={api} />
    </Shell>
  )
}
