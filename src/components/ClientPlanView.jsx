import React, { useEffect, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import ApiService from '../services/api';
import BoxApp from './box/BoxApp';
import { AdminUserProvider } from '../contexts/AdminUserContext';
import { pageFromPath } from '../lib/boxNav';

const SECTION_PATH = {
  dashboard: '/',
  assets: '/assets',
  'work-assets': '/work-assets',
  goals: '/goals',
  loans: '/loans',
  expenses: '/expenses',
  insurance: '/insurance',
  profile: '/profile',
  assumptions: '/growth-assumptions',
  privacy: '/privacy-data',
};

function sectionFromPath(path) {
  const page = pageFromPath(path);
  if (page === 'fp') return 'dashboard';
  if (page === 'work') return 'work-assets';
  if (page === 'assumptions') return 'assumptions';
  if (page === 'privacy') return 'privacy';
  return page;
}

export default function ClientPlanView({ clientId, clientName, onBack, onClientUpdated }) {
  const [activeSection, setActiveSection] = useState('dashboard');
  const { admin, adminLogout } = useAuth();

  useEffect(() => {
    if (!clientId) return;
    ApiService.logPlanView({ clientId }).catch(() => { /* logging must never block viewing */ });
  }, [clientId]);

  const handleLogout = async () => {
    await adminLogout();
    window.location.href = '/';
  };

  const path = SECTION_PATH[activeSection] || '/';

  return (
    <AdminUserProvider userId={clientId} clientName={clientName} onClientUpdated={onClientUpdated}>
      <div className="lm-admin-plan">
        <div className="lm-admin-plan-bar">
          <button type="button" className="lm-tlink" onClick={onBack}>← All clients</button>
          <span className="lm-admin-plan-who">Viewing {clientName}</span>
          <span className="lm-admin-plan-acts">
            <span>{admin?.name || admin?.username || 'Admin'}</span>
            <button type="button" className="lm-btn" onClick={handleLogout}>Logout</button>
          </span>
        </div>
        <BoxApp
          pageKey={pageFromPath(path)}
          accountLabel={clientName}
          onNavigate={(nextPath) => {
            const next = sectionFromPath(nextPath);
            if (next) setActiveSection(next);
          }}
          onExit={onBack}
        />
      </div>
    </AdminUserProvider>
  );
}
