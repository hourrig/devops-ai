import { TriangleAlert } from "lucide-react";
import { Button } from "../ui/Button";
import { Modal } from "../ui/Modal";

export function ConfirmDialog({
  title = "Are you sure?",
  message,
  confirmLabel,
  onConfirm,
  onCancel,
}: {
  title?: string;
  message: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Modal
      alert
      size="md"
      title={title}
      icon={<TriangleAlert size={20} aria-hidden />}
      onClose={onCancel}
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="danger" onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <p className="text-body-md text-light-on-surface-variant">{message}</p>
    </Modal>
  );
}
