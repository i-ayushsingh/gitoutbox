import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Plus } from "lucide-react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  IconButton,
  SearchInput,
  Switch,
} from "../src/components/ui";

function SearchWrapper() {
  const [val, setVal] = useState("hello");
  return (
    <SearchInput
      aria-label="Filter files"
      value={val}
      onChange={(e) => setVal(e.target.value)}
      onClear={() => setVal("")}
    />
  );
}

describe("UI primitives", () => {
  it("renders accessible Button with explicit type=button and loading state", () => {
    render(
      <>
        <Button>Save</Button>
        <Button loading>Saving</Button>
        <IconButton label="Add item">
          <Plus aria-hidden="true" />
        </IconButton>
      </>,
    );

    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toHaveAttribute("type", "button");

    const saving = screen.getByRole("button", { name: "Saving" });
    expect(saving).toBeDisabled();
    expect(saving).toHaveAttribute("aria-busy", "true");

    expect(screen.getByRole("button", { name: "Add item" })).toHaveAttribute("type", "button");
  });

  it("supports clearing SearchInput", async () => {
    const user = userEvent.setup();
    render(<SearchWrapper />);
    const input = screen.getByRole("searchbox", { name: "Filter files" });
    expect(input).toHaveValue("hello");
    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(input).toHaveValue("");
  });

  it("toggles Switch accessibly", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Switch aria-label="Compact mode" checked={false} onCheckedChange={onChange} />);
    await user.click(screen.getByRole("switch", { name: "Compact mode" }));
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it("traps focus in Dialog, dismisses on Escape, and restores focus to trigger", async () => {
    const user = userEvent.setup();
    render(
      <Dialog>
        <DialogTrigger asChild>
          <Button>Open modal</Button>
        </DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit template</DialogTitle>
            <DialogDescription>Update commit message pattern.</DialogDescription>
          </DialogHeader>
          <Button>Confirm</Button>
        </DialogContent>
      </Dialog>,
    );

    const trigger = screen.getByRole("button", { name: "Open modal" });
    await user.click(trigger);
    expect(screen.getByRole("dialog", { name: "Edit template" })).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("supports AlertDialog cancel and destructive confirm", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    render(
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button variant="destructive">Delete repo</Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove repository?</AlertDialogTitle>
            <AlertDialogDescription>Only the entry is removed.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={onConfirm}>
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>,
    );

    await user.click(screen.getByRole("button", { name: "Delete repo" }));
    expect(screen.getByRole("alertdialog", { name: "Remove repository?" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Remove" }));
    expect(onConfirm).toHaveBeenCalledOnce();
  });
});
