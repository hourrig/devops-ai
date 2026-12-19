import { useCallback, useEffect, useState } from "react";
import { addProject, loadProjects, removeProject } from "../lib/savedProjects";
import { SAVED_PROJECTS_CHANGED, emit } from "../lib/events";
import type { SavedProject } from "../types/savedProject";

// The user's saved Projects list. Shared across components through a window
// event, so adding in the modal updates the sidebar immediately.
export function useSavedProjects() {
  const [projects, setProjects] = useState<SavedProject[]>(() => loadProjects(localStorage));

  useEffect(() => {
    const sync = () => setProjects(loadProjects(localStorage));
    window.addEventListener(SAVED_PROJECTS_CHANGED, sync);
    return () => window.removeEventListener(SAVED_PROJECTS_CHANGED, sync);
  }, []);

  const add = useCallback((project: SavedProject) => {
    const next = addProject(localStorage, project);
    setProjects(next);
    emit(SAVED_PROJECTS_CHANGED);
  }, []);

  const remove = useCallback((key: string) => {
    const next = removeProject(localStorage, key);
    setProjects(next);
    emit(SAVED_PROJECTS_CHANGED);
  }, []);

  return { projects, add, remove };
}
