"use client";

import {
	Button,
	ListControlsBar,
	useListDrawerContext,
	useListQuery,
} from "@payloadcms/ui";
import { useEffect, useRef, useState } from "react";

import { isSameWhere } from "../match.js";

import type { Where } from "payload";
import type { CSSProperties } from "react";

export interface QuickFiltersBarProps {
	filters: { key: string; label: string; where: Where }[];
	defaultKey?: string | undefined;
	allLabel: string;
	ariaLabel: string;
	initial: { where?: Where | undefined; strip: boolean };
}

/*
 * Shortcut tied to Payload's class names: Payload exposes no API to close the
 * filter builder, so the open Filters toggle is clicked.
 */
const closeFilterBuilder = (root: HTMLElement | null): void => {
	root
		?.closest(".collection-list")
		?.querySelector<HTMLElement>(
			'.list-controls__toggle-where[aria-expanded="true"]',
		)
		?.click();
};

// ListControlsBar supplies the gutter, padding and divider; the group only wraps its buttons.
const GROUP_STYLE: CSSProperties = {
	display: "flex",
	flexWrap: "wrap",
	gap: "var(--spacer-2)",
};

export const QuickFiltersBar = ({
	filters,
	defaultKey,
	allLabel,
	ariaLabel,
	initial,
}: QuickFiltersBarProps) => {
	const { query, hasActiveFilters, handleWhereChange, refineListData } =
		useListQuery();
	const { isInDrawer } = useListDrawerContext();
	const groupRef = useRef<HTMLDivElement>(null);
	const applied = useRef(false);
	const [settled, setSettled] = useState(false);

	const matched = filters.find((filter) =>
		isSameWhere(filter.where, query.where),
	);
	// Until the default is applied, the unfiltered list stands for it.
	const activeKey =
		matched?.key ??
		(settled || isInDrawer || hasActiveFilters ? undefined : defaultKey);
	const allActive = !hasActiveFilters && activeKey === undefined;

	useEffect(() => {
		if (applied.current || isInDrawer) {
			return;
		}

		/*
		 * Deferred past ListQueryProvider's own mount effect, which runs after
		 * this one and would reset the list query to the server's.
		 */
		const timer = setTimeout(() => {
			applied.current = true;
			setSettled(true);

			// `quickFilter` is cleared in the same URL update that sets the where.
			const refinement = initial.where
				? refineListData({ where: initial.where, quickFilter: undefined })
				: initial.strip
					? refineListData({ quickFilter: undefined })
					: Promise.resolve();

			if (initial.where || matched) {
				void refinement.then(() => {
					closeFilterBuilder(groupRef.current);
				});
			}
		}, 0);

		return () => {
			clearTimeout(timer);
		};
	}, [initial, isInDrawer, matched, refineListData]);

	return (
		<ListControlsBar className="quick-filters">
			<div
				role="group"
				aria-label={ariaLabel}
				className="quick-filters__group"
				style={GROUP_STYLE}
				ref={groupRef}
			>
				<Button
					buttonStyle="secondary"
					size="medium"
					margin={false}
					selected={allActive}
					aria-pressed={allActive}
					onClick={() => void handleWhereChange?.({})}
				>
					{allLabel}
				</Button>
				{filters.map((filter) => (
					<Button
						key={filter.key}
						buttonStyle="secondary"
						size="medium"
						margin={false}
						selected={filter.key === activeKey}
						aria-pressed={filter.key === activeKey}
						onClick={() => void handleWhereChange?.(filter.where)}
					>
						{filter.label}
					</Button>
				))}
			</div>
		</ListControlsBar>
	);
};
