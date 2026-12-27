import { Suspense, lazy } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Result, Spin } from "antd";
import { AuthProvider, useAuth } from "./auth";
import Shell from "./Shell";
import Login from "./pages/Login";
import ChangePassword from "./pages/ChangePassword";
import Users from "./pages/Users";
import MyForms, { UploadNew } from "./pages/MyForms";
import UploadForm from "./pages/UploadForm";
import Review from "./pages/Review";
import ReviewDetail from "./pages/ReviewDetail";
import AllForms from "./pages/AllForms";
import Storage from "./pages/Storage";
import Catalog from "./pages/Catalog";
import Audit from "./pages/Audit";
import Devices from "./pages/Devices";
const Schedule = lazy(() => import("./pages/Schedule"));
const FrameEdit = lazy(() => import("./pages/FrameEdit"));
import Spike from "./Spike";
import { UPLOAD_ROLES, type Role } from "./api";
import { useSearchParams } from "react-router-dom";

const qc = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false } } });

// review: người có suất duyệt cũng được vào (cùng với các vai trò trong roles, nếu có)
function Guard({ roles, review, children }: { roles?: Role[]; review?: boolean; children: React.ReactNode }) {
  const { has, canReview } = useAuth();
  if ((roles || review) && !(review && canReview) && !has(...(roles ?? []))) return <Result status="403" title="Không có quyền truy cập" />;
  return <>{children}</>;
}

function UploadNewRoute() {
  const [sp] = useSearchParams();
  return <UploadNew key={sp.get("force") ?? "0"} force={sp.get("force") === "1"} />;
}

function Gate() {
  const { user, loading } = useAuth();
  if (loading) return <Spin fullscreen />;
  if (!user) return <Login />;
  if (user.mustChangePw) return <ChangePassword forced />;
  return (
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<Navigate to={user.roles.some((r) => UPLOAD_ROLES.includes(r)) ? "/upload/new" : "/schedule"} replace />} />
        <Route path="upload/new" element={<Guard roles={UPLOAD_ROLES}><UploadNewRoute /></Guard>} />
        <Route path="upload/mine" element={<Guard roles={UPLOAD_ROLES}><MyForms /></Guard>} />
        <Route path="upload/:id" element={<Guard roles={UPLOAD_ROLES}><UploadForm /></Guard>} />
        <Route path="upload" element={<Navigate to="/upload/new" replace />} />
        <Route path="review" element={<Guard review><Review /></Guard>} />
        <Route path="review/:id" element={<Guard review roles={["mod"]}><ReviewDetail /></Guard>} />
        <Route path="schedule" element={<Suspense fallback={<Spin />}><Schedule /></Suspense>} />
        <Route path="frame-edit" element={<Guard roles={["sua_khung"]}><Suspense fallback={<Spin />}><FrameEdit /></Suspense></Guard>} />
        <Route path="forms" element={<Guard review roles={["mod"]}><AllForms /></Guard>} />
        <Route path="devices" element={<Guard roles={["mod"]}><Devices /></Guard>} />
        <Route path="storage" element={<Guard roles={[]}><Storage /></Guard>} />
        <Route path="catalog" element={<Guard roles={[]}><Catalog /></Guard>} />
        <Route path="audit" element={<Guard roles={[]}><Audit /></Guard>} />
        <Route path="users" element={<Guard roles={[]}><Users /></Guard>} />
        <Route path="account" element={<ChangePassword />} />
        <Route path="spike" element={<Guard roles={[]}><Spike /></Guard>} />
        <Route path="*" element={<Result status="404" title="Không tìm thấy trang" />} />
      </Route>
    </Routes>
  );
}

export default function App() {
  return (
    <QueryClientProvider client={qc}>
      <AuthProvider>
        <BrowserRouter>
          <Gate />
        </BrowserRouter>
      </AuthProvider>
    </QueryClientProvider>
  );
}
