# Miso spectator

`miso.glb` reuses Platformer's active `Assets/Game/Resources/MisoCompanionActor.prefab`, its Azure Gaze rig, painted coat and facial pigments, whiskers, eyebrows and reduced fur geometry. It faces +Z with +Y up and includes 27 joints and 15 native animation clips. The game blends `Sit`, `Stand`, `WalkForward` and `LieLookAround`, layering ball tracking, a forepaw reach, breathing, ear and tail motion over them.

The self-contained asset is 5.26 MiB with 89,849 triangles. Its embedded textures include the coat/face atlas, normal map and hair coverage. Unity's expression morphs, pose corrections and full fur shaders are not included, so the fur is coarser than the generated concepts.

Export and validation notes: `Temp/miso-spectator/asset-report.md`. The read-only source converter is `Temp/miso-spectator/export-miso.py` with `export-simplify.mjs`; source files remain in `F:/gamelab/platformer`.

SHA-256: `ec849c61379148d0b62319ebe17b3f8abb1c98a7e39930fd8df7f7c41594d68e`.
