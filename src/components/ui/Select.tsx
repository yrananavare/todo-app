import type { ComponentProps } from "react";
import { Icon } from "./Icon";

export function Select(props: ComponentProps<"select">) {
  return <span className="select-control" dir={props.dir}>
    <select {...props} />
    <Icon name="chevron-down" />
  </span>;
}
