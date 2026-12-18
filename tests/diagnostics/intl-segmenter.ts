// The native implementation covers Unicode grapheme segmentation, and ICU
// answers word segmentation; locale negotiation over several tags and
// sentence segmentation stay fenced.
new Intl.Segmenter(["en-US", "de"], { granularity: "sentence", localeMatcher: "lookup" });
Intl.Segmenter.supportedLocalesOf(["en-US"]);
// End of the diagnostic fixture.
