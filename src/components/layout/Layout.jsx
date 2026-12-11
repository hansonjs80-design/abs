import { lazy, Suspense, useRef, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import useMobilePinchZoom from '../../hooks/useMobilePinchZoom';
import { isStatsPatientHistoryRoute } from '../../lib/statsPatientHistoryEvent';
import Header from './Header';
import Sidebar from './Sidebar';
import BottomNav from './BottomNav';
import TopTabs from './TopTabs';

const StatsPatientHistoryModal = lazy(() => import('../shockwave/StatsPatientHistoryModal'));

export default function Layout() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const contentRef = useRef(null);
  const location = useLocation();
  const showStatsPatientHistory = isStatsPatientHistoryRoute(location.pathname);
  useMobilePinchZoom(contentRef);

  const toggleSidebar = () => {
    if (window.innerWidth <= 768) setMobileOpen(!mobileOpen);
  };

  return (
    <div className="app-layout">
      <Sidebar 
        isOpen={mobileOpen} 
        isCollapsed={false}
        onClose={() => setMobileOpen(false)} 
      />
      <div className="app-main">
        <Header onMenuToggle={toggleSidebar} />
        <TopTabs />
        <main ref={contentRef} className="app-content">
          <Outlet />
        </main>
        <BottomNav />
      </div>
      {showStatsPatientHistory && (
        <Suspense fallback={null}>
          <StatsPatientHistoryModal />
        </Suspense>
      )}
    </div>
  );
}
