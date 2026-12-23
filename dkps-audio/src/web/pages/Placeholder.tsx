import { Empty, Typography } from "antd";

export default function Placeholder({ title, note }: { title: string; note: string }) {
  return (
    <>
      <Typography.Title level={4}>{title}</Typography.Title>
      <Empty description={note} />
    </>
  );
}
