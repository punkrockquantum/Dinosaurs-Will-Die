# Multi-Site Opportunity Playbook V7.2 - Complete source archive

This package contains the **complete, unmodified source** of the standalone V7.2 HTML application, divided into consecutive Markdown code blocks for review and GitHub upload.

## Contents

- `V7_2_Code_Part_01.md`
- `V7_2_Code_Part_02.md`
- `V7_2_Code_Part_03.md`
- `V7_2_Code_Part_04.md`
- `V7_2_Code_Part_05.md`
- `V7_2_Code_Part_06.md`
- `V7_2_Code_Part_07.md`
- `V7_2_Code_Part_08.md`

## Architecture

- Frontend: HTML, CSS and vanilla JavaScript, including inline map assets.
- Persistence: browser localStorage plus JSON import/export.
- Server/backend: **none**. No API server, database or server-side code is part of this version.
- Customer data: this is the blank template, not the Apple/OpenAI/Anthropic populated snapshots.

## Restore a runnable HTML file

1. Extract the archive and keep the Markdown parts together.
2. Run `python reconstruct.py` from the extracted folder.
3. Open the generated `index.html` in Edge or Chrome.

Do not upload only the `.md` files expecting GitHub Pages to execute them. Publish the reconstructed `index.html` in a dedicated subfolder after your repository owner's review.

SHA256 of the original HTML (UTF-8): `fad417fcdeeae9788e367d8c0e9f8cfa37ab88f5140039810ce1d135b2c708ea`
