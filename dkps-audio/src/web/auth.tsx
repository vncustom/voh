import { createContext, useContext, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, api, type Me, type Role } from "./api";

interface AuthCtx {
  user: Me | null;
  loading: boolean;
  login: (username: string, password: string) => Promise<Me>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
  has: (...roles: Role[]) => boolean;
  canReview: boolean; // có suất duyệt (theo đơn vị + chức vụ)
}

const Ctx = createContext<AuthCtx>(null!);
export const useAuth = () => useContext(Ctx);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["me"],
    retry: false,
    staleTime: 60_000,
    queryFn: async () => {
      try {
        return (await api<{ user: Me }>("/api/auth/me")).user;
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
  });
  const user = q.data ?? null;

  const value: AuthCtx = {
    user,
    loading: q.isLoading,
    async login(username, password) {
      const r = await api<{ user: Me }>("/api/auth/login", { body: { username, password } });
      qc.setQueryData(["me"], r.user);
      return r.user;
    },
    async logout() {
      await api("/api/auth/logout", { method: "POST", body: {} }).catch(() => {});
      qc.clear();
      qc.setQueryData(["me"], null);
    },
    async refresh() {
      await qc.invalidateQueries({ queryKey: ["me"] });
    },
    has: (...roles) => !!user && (user.roles.includes("admin") || roles.some((r) => user.roles.includes(r))),
    canReview: !!user && user.reviewSlots.length > 0,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
