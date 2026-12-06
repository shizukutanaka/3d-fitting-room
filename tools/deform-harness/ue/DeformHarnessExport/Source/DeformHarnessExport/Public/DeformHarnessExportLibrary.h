#pragma once

#include "Kismet/BlueprintFunctionLibrary.h"
#include "DeformHarnessExportLibrary.generated.h"

class UGeometryCache;
class USkeletalMesh;
class USkeletalMeshComponent;

/**
 * Writes <OutDir>/meta.json, rest.f32, frames.f32 in the format read by
 * `node tools/deform-harness/run.mjs import-ue`. Positions are written as UE
 * gives them (centimetres, UE axes); the harness finds the axis mapping.
 * Callable from editor Python as unreal.DeformHarnessExportLibrary.
 */
UCLASS()
class UDeformHarnessExportLibrary : public UBlueprintFunctionLibrary
{
	GENERATED_BODY()
public:
	/**
	 * Ground truth: every track of a Geometry Cache (e.g. generated from a Chaos Flesh cache),
	 * frames 0..Loops*NumFrames-1 at Fps. rest.f32 comes from BindPoseMesh LOD0, which must have
	 * the cache's vertex count and order (UNVERIFIED for Chaos Flesh generated caches; the harness
	 * import fails loudly if not).
	 */
	UFUNCTION(BlueprintCallable, Category = "DeformHarness")
	static bool ExportGeometryCache(UGeometryCache* Cache, USkeletalMesh* BindPoseMesh, const FString& OutDir, int32 NumFrames, float Fps, int32 Loops = 1);

	/**
	 * Candidate: the component's CPU-skinned LOD0 vertices after stepping its
	 * single-node animation to each frame. Whether a mesh deformer (ML Deformer)
	 * is included is UNVERIFIED; the harness rejects a candidate equal to LBS.
	 */
	UFUNCTION(BlueprintCallable, Category = "DeformHarness")
	static bool ExportSkinnedComponent(USkeletalMeshComponent* Component, const FString& OutDir, int32 NumFrames, float Fps);
};
