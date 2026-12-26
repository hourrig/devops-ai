import { createContext, useContext, useEffect, useMemo, useReducer, type ReactNode } from "react";
import { loadProjectSetups, saveProjectSetups } from "../lib/projectSetups";
import { createRentalService, type RentalService } from "../services";
import {
  createInitialState,
  currentDrafts,
  EMPTY_DRAFT,
  rentalReducer,
  type AppAction,
  type AppState,
} from "./rentalReducer";

interface RentalContextValue {
  state: AppState;
  dispatch: React.Dispatch<AppAction>;
  rentalService: RentalService;
}

const RentalContext = createContext<RentalContextValue | null>(null);

export function RentalProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(rentalReducer, undefined, () => ({
    ...createInitialState(),
    drafts: loadProjectSetups(localStorage, EMPTY_DRAFT),
  }));
  useEffect(() => saveProjectSetups(localStorage, currentDrafts(state)), [state]);
  const rentalService = useMemo(() => createRentalService(), []);

  const value = useMemo(
    () => ({ state, dispatch, rentalService }),
    [state, rentalService],
  );

  return <RentalContext.Provider value={value}>{children}</RentalContext.Provider>;
}

export function useRentalState(): RentalContextValue {
  const ctx = useContext(RentalContext);
  if (!ctx) {
    throw new Error("useRentalState must be used within a RentalProvider");
  }
  return ctx;
}
