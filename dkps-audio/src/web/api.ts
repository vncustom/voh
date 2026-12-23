export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code = "",
    public data: unknown = null,
  ) {
    super(message);
  }
}

export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(path, {
    method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
    headers: {
      "X-Requested-With": "dkps",
      ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* không phải JSON */
  }
  if (!res.ok) {
    const code = (data as { error?: string } | null)?.error ?? "";
    // mã lỗi ngắn (unauthorized, forbidden…) không hiển thị thẳng cho người dùng
    const msg = code && code.includes(" ") ? code : code === "dropbox" ? "Kho lưu trữ Dropbox đang gặp lỗi, thử lại sau hoặc báo admin" : res.status === 403 ? "Bạn không có quyền thực hiện thao tác này" : `Lỗi ${res.status}`;
    throw new ApiError(res.status, msg, code, data);
  }
  return data as T;
}

export interface Me {
  username: string;
  fullName: string;
  roles: Role[];
  mustChangePw: boolean;
}

export type Role = "admin" | "bien_tap_audio" | "bien_tap_kiem_duyet" | "kiem_duyet_noi_dung" | "kiem_duyet_phat_song";

export const ROLE_LABEL: Record<Role, string> = {
  admin: "Quản trị",
  bien_tap_audio: "Biên tập audio",
  bien_tap_kiem_duyet: "Biên tập kiểm duyệt",
  kiem_duyet_noi_dung: "Kiểm duyệt nội dung",
  kiem_duyet_phat_song: "Kiểm duyệt phát sóng",
};
export const ALL_ROLES = Object.keys(ROLE_LABEL) as Role[];
