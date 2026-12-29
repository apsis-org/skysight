import type { EditField, EditValue_Serialize as EditValue } from "../bindings";
import { Avatar } from "./Avatar";
import { LabelChip } from "./LabelList";

/** Choices shown at once. Organizations can have thousands of people; typing narrows them down. */
export const MAX_SHOWN = 200;

/** Texts where values of a field are chosen. */
export const CHOICE_TEXT: Record<
  EditField,
  { add: string; find: string; none: string; noMatch: string }
> = {
  labels: {
    add: "Add labels",
    find: "Find a label",
    none: "This repository has no labels.",
    noMatch: "No matching labels.",
  },
  assignees: {
    add: "Assign people",
    find: "Find a person",
    none: "Nobody can be assigned.",
    noMatch: "No matching people.",
  },
  project: {
    add: "Add to projects",
    find: "Find a project",
    none: "There are no open projects you can change.",
    noMatch: "No matching projects.",
  },
};

/** A label, person, or project as shown among the choices. */
export function ChoiceName({ field, value }: { field: EditField; value: EditValue }) {
  switch (field) {
    case "labels":
      return <LabelChip label={{ name: value.name, color: value.color ?? "ededed" }} />;
    case "assignees":
      return (
        <span className="column-filter-person">
          <Avatar login={value.name} url={value.avatarUrl} title="" />
          <span className="column-filter-name">{value.name}</span>
        </span>
      );
    case "project":
      return <span className="column-filter-name">{value.name}</span>;
  }
}
