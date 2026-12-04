"use client";

import { useEffect, useState } from "react";

import type React from "react";

/**
 * Renders its children only once the page is known not to be framed, for
 * browsers that send no `Sec-Fetch-Dest` on the consent POST.
 */
export const McpxConsentFrameGuard: React.FC<{ children: React.ReactNode }> = ({
	children,
}) => {
	const [topLevel, setTopLevel] = useState(false);

	useEffect(() => {
		setTopLevel(window.top === window.self);
	}, []);

	return topLevel ? children : null;
};
