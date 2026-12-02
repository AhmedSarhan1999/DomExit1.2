import React from 'react';
import { Outlet } from 'react-router-dom';
import { UnifiedNavbar } from './UnifiedNavbar';
import { UnifiedFooter } from './UnifiedFooter';
import { AuthModal } from '../auth/AuthModal';

export const PublicLayout: React.FC = () => {
  return (
    <div className="flex flex-col min-h-screen bg-white max-w-full overflow-x-clip">
      <UnifiedNavbar />
      <main id="main-content" tabIndex={-1} className="flex-1 min-w-0 outline-none">
        <Outlet />
      </main>
      <UnifiedFooter />
      <AuthModal />
    </div>
  );
};
