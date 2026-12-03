import { ReadingModeHeader } from "adapters/obsidian/ui/editors/ReadingModeHeader";
import { RemoteMarkdownHeaderView } from "adapters/obsidian/ui/editors/markdownView/RemoteMarkdownHeaderView";
import { mountReadingHeader } from "adapters/obsidian/ui/editors/readingMode";
import { SpaceManagerProvider } from "core/react/context/SpaceManagerContext";
import MakeMDPlugin from "main";
import { MarkdownPostProcessorContext } from "obsidian";
import React from "react";
import { pathToString } from "utils/path";
import { urlRegex } from "utils/regex";

export const replaceInlineContext = (
  plugin: MakeMDPlugin,
  el: HTMLElement,
  ctx: MarkdownPostProcessorContext
) => {
  mountReadingHeader(plugin.ui, el, ctx, (root) => {
    if (ctx.sourcePath.match(urlRegex)) {
      root.render(
        <SpaceManagerProvider superstate={plugin.superstate}>
          <RemoteMarkdownHeaderView
            superstate={plugin.superstate}
            fm={ctx.frontmatter}
            name={pathToString(ctx.sourcePath)}
          />
        </SpaceManagerProvider>
      );
    } else {
      root.render(<ReadingModeHeader superstate={plugin.superstate} filePath={ctx.sourcePath} />);
    }
  });
};
