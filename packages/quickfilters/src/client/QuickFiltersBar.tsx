"use client";

import {
	Button,
	ListControlsBar,
	useListDrawerContext,
	useListQuery,
} from "@payloadcms/ui";
import { useEffect, useRef, useState } from "react";

import { isActiveQuickFilter, quickFilterQuery } from "../match.js";

import type { Where } from "payload";
import type { CSSProperties } from "react";

export interface QuickFiltersBarProps {
	filters: {
		key: string;
		label: string;
		where: Where;
		groupBy?: string | undefined;
	}[];
	defaultKey?: string | undefined;
	allLabel: string;
	ariaLabel: string;
	initial: {
		where?: Where | undefined;
		groupBy?: string | undefined;
		strip: boolean;
	};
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
	const { query, hasActiveFilters, refineListData } = useListQuery();
	const { isInDrawer } = useListDrawerContext();
	const groupRef = useRef<HTMLDivElement>(null);
	const applied = useRef(false);
	const [settled, setSettled] = useState(false);

	// A bar with a grouped filter owns grouping; drawers stay where-only.
	const grouping = !isInDrawer && filters.some((f) => f.groupBy !== undefined);

	const matched = filters.find((filter) =>
		isActiveQuickFilter(filter, query, grouping),
	);
	// Until the default is applied, the unfiltered list stands for it.
	const activeKey =
		matched?.key ??
		(settled || isInDrawer || hasActiveFilters ? undefined : defaultKey);
	const allActive =
		!hasActiveFilters &&
		activeKey === undefined &&
		!(grouping && query.groupBy);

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
				? refineListData({
						...quickFilterQuery(
							{ where: initial.where, groupBy: initial.groupBy },
							grouping,
						),
						quickFilter: undefined,
					})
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
	}, [grouping, initial, isInDrawer, matched, refineListData]);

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
					onClick={() =>
						void refineListData(quickFilterQuery({ where: {} }, grouping))
					}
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
						onClick={() =>
							void refineListData(quickFilterQuery(filter, grouping))
						}
					>
						{filter.label}
					</Button>
				))}
			</div>
		</ListControlsBar>
	);
};
