import React from "react";
import type { Category } from "../types";

interface CategorySelectProps {
  categories: Category[];
  value: string | null;
  enabled: boolean;
  onChange: (categoryId: string | null) => void;
}

export const CategorySelect: React.FC<CategorySelectProps> = ({
  categories,
  value,
  enabled,
  onChange,
}) => {
  if (!enabled) return null;
  return (
    <select
      className="input category-select"
      value={value ?? ""}
      aria-label="Channel category"
      onChange={(event) => onChange(event.target.value || null)}
    >
      <option value="">Uncategorised</option>
      {categories
        .filter((category) => !category.parentId)
        .map((parent) => (
          <React.Fragment key={parent.id}>
            <option value={parent.id}>{parent.name}</option>
            {categories
              .filter((category) => category.parentId === parent.id)
              .map((category) => (
                <option key={category.id} value={category.id}>
                  ↳ {category.name}
                </option>
              ))}
          </React.Fragment>
        ))}
    </select>
  );
};
