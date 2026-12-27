import { useSearchParams } from "react-router-dom";
import { Typography } from "antd";
import FrameSchedule from "./FrameSchedule";

const VIEWS = ["timeGridWeek", "timeGridDay", "listWeek"];

/** Trang sửa khung phát sóng tham khảo (admin và người có vai trò "Sửa khung"). */
export default function FrameEdit() {
  const [sp, setSp] = useSearchParams();
  const view = VIEWS.includes(sp.get("view") ?? "") ? sp.get("view")! : "timeGridWeek";
  const update = (patch: Record<string, string>) =>
    setSp((p) => {
      const n = new URLSearchParams(p);
      for (const [k, v] of Object.entries(patch)) n.set(k, v);
      return n;
    }, { replace: true });

  return (
    <>
      <Typography.Title level={4}>Sửa khung phát sóng</Typography.Title>
      <FrameSchedule
        edit channelCode={sp.get("channel") ?? ""} onChannel={(channel) => update({ channel })} view={view} date={sp.get("date") ?? undefined}
        onView={(v, date) => (sp.get("view") !== v || sp.get("date") !== date) && update({ view: v, date })}
      />
    </>
  );
}
