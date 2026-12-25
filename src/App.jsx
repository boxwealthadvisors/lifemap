import React from 'react'
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom'
import { AuthProvider } from './contexts/AuthContext'
import { ChartProvider } from './contexts/ChartContext'
import Shell from './components/Shell.jsx'
import BoxApp from './components/box/BoxApp.jsx'
import GoalsPage from './pages/GoalsPage.jsx'
import SuperAdminPage from './pages/SuperAdminPage.jsx'
import AdminPage from './pages/AdminPage.jsx'
import ErrorBoundary from './components/ErrorBoundary.jsx'
import { Toaster } from './components/ui/sonner.jsx'
import ResetPasswordPage from './pages/ResetPasswordPage.jsx'
import SetPasswordPage from './pages/SetPasswordPage.jsx'
import PrivacyPage from './pages/PrivacyPage.jsx'
import TermsPage from './pages/TermsPage.jsx'
import AuthModal from './components/AuthModal.jsx'
import './App.css'
import './styles/box-ui.css'
import './styles/box-app.css'

function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <ChartProvider>
          <Router>
            <div className="App">
              <Routes>
                <Route path="/" element={<BoxApp />} />
                <Route path="/assets" element={<BoxApp />} />
                <Route path="/work-assets" element={<BoxApp />} />
                <Route path="/goals" element={<BoxApp />} />
                <Route path="/loans" element={<BoxApp />} />
                <Route path="/expenses" element={<BoxApp />} />
                <Route path="/goals-original" element={
                  <Shell>
                    <ErrorBoundary>
                      <GoalsPage />
                    </ErrorBoundary>
                  </Shell>
                } />
                <Route path="/insurance" element={<BoxApp />} />
                <Route path="/growth-assumptions" element={<BoxApp />} />
                <Route path="/profile" element={<BoxApp />} />
                <Route path="/privacy-data" element={<BoxApp />} />
                {/* Public account + legal pages */}
                <Route path="/reset-password" element={<ResetPasswordPage />} />
                <Route path="/set-password" element={<SetPasswordPage />} />
                <Route path="/privacy" element={<PrivacyPage />} />
                <Route path="/terms" element={<TermsPage />} />
                {/* Admin Routes - without Shell navigation */}
                <Route path="/super-admin/login" element={<Navigate to="/?signin=1" replace />} />
                <Route path="/super-admin" element={<SuperAdminPage />} />
                <Route path="/admin/login" element={<Navigate to="/?signin=1" replace />} />
                <Route path="/admin" element={<AdminPage />} />
              </Routes>
              <AuthModal />
              <Toaster />
            </div>
          </Router>
        </ChartProvider>
      </AuthProvider>
    </ErrorBoundary>
  )
}

export default App

