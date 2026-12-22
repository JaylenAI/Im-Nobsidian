import { ConversionPipeline } from "./pipeline.js";
import { FrontmatterExtractor } from "./pre-processors/frontmatter.js";
import { MarkdownEmbedNormalizer } from "./pre-processors/markdown-link.js";
import { WikilinkResolver, type WikilinkResolverFn } from "./pre-processors/wikilink.js";
import { CalloutTransformer } from "./pre-processors/callout.js";
import { MathNormalizer } from "./pre-processors/math.js";
import { EmbedResolver } from "./pre-processors/embed.js";
import { PreserveMarkerCollector } from "./pre-processors/preserve-marker.js";
import { UnsupportedBlockStripper } from "./pre-processors/unsupported-block-stripper.js";
import { PropertiesTableInjector } from "./pre-processors/properties-table.js";
import { InlineAnnotationPreserver } from "./pre-processors/html-annotation.js";
import { CommentStripper } from "./pre-processors/comment-stripper.js";
import { ListedCodeLifter } from "./pre-processors/listed-code-lifter.js";
import { FootnoteGuard } from "./pre-processors/footnote-guard.js";
import { TableAlignmentGuard } from "./pre-processors/table-alignment.js";
import { CodeLanguageGuard } from "./pre-processors/code-language-guard.js";
import { BlankLineCollapser } from "./pre-processors/blank-line-collapser.js";
import { HeadingMarkerLifter } from "./pre-processors/heading-marker-lifter.js";
import { LargeFileLinkStripper } from "./pre-processors/large-file-link-stripper.js";
import { MentionToWikilink } from "./post-processors/mention-to-wikilink.js";
import { HighlightRestorer } from "./post-processors/highlight-restorer.js";
import { TableAlignmentRestorer } from "./post-processors/table-alignment-restorer.js";
import { CodeLanguageRestorer } from "./post-processors/code-language-restorer.js";
import { PreserveMarkerInjector } from "./post-processors/preserve-marker-injector.js";
import { CalloutRestorer } from "./post-processors/callout-restorer.js";
import { ColorAnnotator } from "./post-processors/color-annotator.js";
import { FrontmatterGenerator } from "./post-processors/frontmatter-generator.js";
import { LocalImageRestorer } from "./post-processors/local-image-restorer.js";
import { PropertiesTableRestorer } from "./post-processors/properties-table-restorer.js";
import { BlockSpacer } from "./post-processors/block-spacer.js";
import { CommentRestorer } from "./post-processors/comment-restorer.js";
import { LocalFormRestorer } from "./post-processors/local-form-restorer.js";
import { HeadingMarkerPlacer } from "./post-processors/heading-marker-placer.js";
import { ItemMediaJoiner } from "./post-processors/item-media-joiner.js";
import { FinalNewline } from "./post-processors/final-newline.js";
import { sentForm } from "./sent-form.js";

export interface PipelineOptions {
  readonly wikilinkResolver?: WikilinkResolverFn;
}

export function createDefaultPipeline(options?: PipelineOptions): ConversionPipeline {
  const pipeline = new ConversionPipeline();

  pipeline.registerPreProcessor(new HeadingMarkerLifter());
  pipeline.registerPreProcessor(new LargeFileLinkStripper());
  pipeline.registerPreProcessor(new InlineAnnotationPreserver());
  pipeline.registerPreProcessor(new UnsupportedBlockStripper());
  pipeline.registerPreProcessor(new CommentStripper());
  pipeline.registerPreProcessor(new FrontmatterExtractor());
  pipeline.registerPreProcessor(new ListedCodeLifter());
  pipeline.registerPreProcessor(new FootnoteGuard());
  pipeline.registerPreProcessor(new PropertiesTableInjector());
  pipeline.registerPreProcessor(new MarkdownEmbedNormalizer());
  pipeline.registerPreProcessor(new WikilinkResolver(options?.wikilinkResolver));
  pipeline.registerPreProcessor(new CalloutTransformer());
  pipeline.registerPreProcessor(new TableAlignmentGuard());
  pipeline.registerPreProcessor(new CodeLanguageGuard());
  pipeline.registerPreProcessor(new MathNormalizer());
  pipeline.registerPreProcessor(new EmbedResolver());
  pipeline.registerPreProcessor(new BlankLineCollapser());
  pipeline.registerPreProcessor(new PreserveMarkerCollector());

  pipeline.registerPostProcessor(new PropertiesTableRestorer());
  pipeline.registerPostProcessor(new LocalImageRestorer());
  pipeline.registerPostProcessor(new HighlightRestorer());
  pipeline.registerPostProcessor(new TableAlignmentRestorer());
  pipeline.registerPostProcessor(new CodeLanguageRestorer());
  pipeline.registerPostProcessor(new PreserveMarkerInjector());
  pipeline.registerPostProcessor(new MentionToWikilink());
  pipeline.registerPostProcessor(new CalloutRestorer());
  pipeline.registerPostProcessor(new ColorAnnotator());
  pipeline.registerPostProcessor(new FrontmatterGenerator());
  pipeline.registerPostProcessor(new BlockSpacer());
  pipeline.registerPostProcessor(new CommentRestorer());
  pipeline.registerPostProcessor(new ItemMediaJoiner());
  pipeline.registerPostProcessor(new FinalNewline());
  pipeline.registerPostProcessor(
    new LocalFormRestorer((note, context, children) => sentForm(pipeline, note, context, children)),
  );
  pipeline.registerPostProcessor(new HeadingMarkerPlacer());

  return pipeline;
}
