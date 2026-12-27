# Third-Party Notices

## Bundled HTML parser

The npm package includes Cheerio's HTML loader and its supporting libraries in `dist/html.js`. The build collects their license texts in `dist/html-licenses.txt`. The ISC notice for boolbase 1.0.0 comes from the [upstream license](https://github.com/fb55/boolbase/blob/master/LICENSE).

## EhViewer title extraction

The structural title extraction used for EhViewer-compatible similar-gallery search is adapted from `EhUtils.extractTitle` in [EhViewer-NekoInverter/EhViewer](https://github.com/EhViewer-NekoInverter/EhViewer/blob/master/app/src/main/java/com/hippo/ehviewer/client/EhUtils.kt).

Copyright 2016 Hippo Seven and EhViewer contributors.

Licensed under the Apache License, Version 2.0. The license text is available at <https://www.apache.org/licenses/LICENSE-2.0>.

No other EhViewer source code, assets, or data are bundled with this package.

## EhTagTranslation database

Chinese tag translations are fetched at runtime from [EhTagTranslation/Database](https://github.com/EhTagTranslation/Database).

The database is provided under the Creative Commons Attribution-NonCommercial-ShareAlike 3.0 China Mainland license (CC BY-NC-SA 3.0 CN). The license text is available at <https://github.com/EhTagTranslation/Database/blob/master/LICENSE.md>.

The database is not bundled with this package. Translation results retain the source repository, revision, version, and license metadata.

## EHWiki tag definitions

Tag definitions are fetched at runtime from [EHWiki](https://ehwiki.org/) and returned with their source page URLs.

EHWiki content is provided under the GNU Free Documentation License, Version 1.2. The license and copyright information is available at <https://ehwiki.org/wiki/EHWiki:Copyrights>.

EHWiki content is not bundled with this package.
