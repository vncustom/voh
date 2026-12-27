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
  dsBan: string;
  reviewSlots: Slot[];
  checkChannels: number[];
  approveChannels: number[];
}

export type Role = "admin" | "bien_tap_audio" | "ban_phu_trach" | "mod" | "sua_khung";

// Kiểm tra / Duyệt phát sóng không nằm ở đây: gán theo từng kênh
export const ROLE_LABEL: Record<Role, string> = {
  bien_tap_audio: "Biên tập",
  ban_phu_trach: "Duyệt nội dung",
  mod: "MOD",
  sua_khung: "Sửa khung",
  admin: "Quản trị",
};
export const UPLOAD_ROLES: Role[] = ["bien_tap_audio", "mod"];
export const ALL_ROLES = Object.keys(ROLE_LABEL) as Role[];

export type Slot = "noi_dung" | "kiem_tra_ps" | "duyet_ps";
export const SLOTS: Slot[] = ["noi_dung", "kiem_tra_ps", "duyet_ps"]; // theo đúng thứ tự duyệt
/** Trạng thái phiếu -> bước đang đến lượt. */
export const ACTIVE_SLOT: Record<string, Slot | undefined> = { cho_duyet_nd: "noi_dung", cho_duyet_ps: "kiem_tra_ps", dat_chuan: "duyet_ps" };
export const SLOT_LABEL: Record<string, string> = {
  noi_dung: "Duyệt nội dung",
  kiem_tra_ps: "Kiểm tra phát sóng",
  duyet_ps: "Duyệt phát sóng",
  // chỉ còn trong lịch sử của quy trình cũ
  bt_kiem_duyet: "Biên tập kiểm duyệt",
  phat_song: "Kiểm duyệt phát sóng",
};

export const RADIO_TYPE: Record<string, string> = { thong_thuong: "Thông thường", truc_tiep: "Trực tiếp" };
