"""Cache top-level page numbers from a PDF rendered from the same report."""
from __future__ import annotations

import argparse
import json
import pathlib
import subprocess

from docx import Document

from build_docx import OUT


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("pdf", type=pathlib.Path)
    options = parser.parse_args()
    pdf = subprocess.check_output(["pdftotext", "-layout", str(options.pdf), "-"], text=True)
    pages = [" ".join(page.split()) for page in pdf.split("\f")]
    headings = [p.text for p in Document(OUT).paragraphs if p.style.name == "Heading 1"]
    index = []
    for heading in headings:
        matching = [page for page, text in enumerate(pages, 1) if page > 2 and heading in text]
        if not matching:
            raise ValueError(f"Heading not found in body of the rendered PDF: {heading}")
        index.append({"heading": heading, "page": matching[0]})
    (OUT.parent / "toc-cache.json").write_text(json.dumps(index, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
