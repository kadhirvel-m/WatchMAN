# Face test images (public domain)

Used only by `tests/integration/test_face_models_real.py`, which runs the real YuNet + SFace weights
pinned in `ml/models.yaml`. The images are official photos of members of the US Congress. They come
from the GPO Member Guide (US Government Publishing Office) as archived by the
[`unitedstates/images`](https://github.com/unitedstates/images) project. That project describes its
contents as "Public domain images of members of the US Congress", and each photo's
`congress/metadata/<bioguide>.yaml` names its source as `GPO Member Guide`. They are works of the US
federal government (17 U.S.C. § 105), so they are **public domain**. No attribution is required; we give
the source anyway.

We chose photos of public officials because the sandbox that built these tests could not reach
Wikimedia Commons or other CC0 portrait sources, and the requirement was: a clear public-domain licence,
two *different* photos of the same person (taken years apart), and other people for the impostor checks.

| File | Person (Bioguide id) | Source (commit-pinned) | Upstream sha256 |
|---|---|---|---|
| `amash_1.jpg` | Justin Amash (A000367), older photo, no glasses | <https://raw.githubusercontent.com/unitedstates/images/2c417401ef0d5ec48654cec8257cb0cf740d7ac5/congress/original/A000367.jpg> | `41c2c17f423cf42bb81284d41128760b20afb26d1ca3dea3f58d517715e3a543` |
| `amash_2.jpg` | Justin Amash (A000367), 114th Congress photo, glasses | <https://raw.githubusercontent.com/unitedstates/images/eabe7ac6c5287152b42b5069eef9b8413b846586/congress/original/A000367.jpg> | `47b2e78b279fc0b2ff07116fdd2d5178e72ec03446d0a7658c1e34499982ec27` |
| `black_1.jpg` | Diane Black (B001273), older photo | <https://raw.githubusercontent.com/unitedstates/images/2c417401ef0d5ec48654cec8257cb0cf740d7ac5/congress/original/B001273.jpg> | `f0d06ea48dc6705873e7cab22cfb6684f4ce7655fbd85c9504be35a24ae5e7cd` |
| `black_2.jpg` | Diane Black (B001273), 114th Congress photo | <https://raw.githubusercontent.com/unitedstates/images/eabe7ac6c5287152b42b5069eef9b8413b846586/congress/original/B001273.jpg> | `13afa18ff38b4385f855228c2bf6da4fac352a4d46575c3684ff214fb2b50321` |
| `cummings_1.jpg` | Elijah E. Cummings (C000984), 114th Congress photo | <https://raw.githubusercontent.com/unitedstates/images/eabe7ac6c5287152b42b5069eef9b8413b846586/congress/original/C000984.jpg> | `9fd530c15fdf1ea84a74ad4612dcd31e8d3edcd8c82f75bc8888bf528ee11864` |

**Changes from upstream:** each photo was cropped to head and shoulders around the YuNet face box
(about 2x the face width), resized to 300 px wide (INTER_AREA) and re-encoded as JPEG at quality 88.
Each file is about 20–26 KB. The tests build the multi-face and no-face cases at runtime from these
files, or from synthetic pixels, so no extra images are stored.

Committed file sha256 values:

```
0f8e4f8814633ec7d10d5fdae23f1de3f3b45565fe567226997080589b390f5d  amash_1.jpg
c6acfb8d3bae1dca016ef791d787125dc1ce2b63c930e7549afc4edfdc75d577  amash_2.jpg
cc8a769a3c12ff4492d44eb48fa039aae40adff1b18918bec11a3057f7f0394d  black_1.jpg
1c8a6300a88ec2bc5ef3a11696f239eb7efb4a1b719739e56ffa2c2a51a1410a  black_2.jpg
307356d3d737d31df41c8e991ea7937b9aa7586de31983736dcb938412a91730  cummings_1.jpg
```

**Use limits:** these images are test fixtures only. Do not use them in marketing, demos or UI
screenshots. Public-domain status covers copyright. It does not grant publicity or endorsement rights.
WatchMAN enrols staff faces only from photos uploaded with active consent (P10). These fixtures never
enter a tenant gallery.
