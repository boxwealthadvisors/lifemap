import { createContext, useContext } from 'react'

export const PlanContext = createContext(null)

export const usePlan = () => {
  const ctx = useContext(PlanContext)
  if (!ctx) throw new Error('usePlan must be used within PlanProvider')
  return ctx
}
