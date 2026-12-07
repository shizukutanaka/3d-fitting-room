#pragma once

#include "Kismet/BlueprintFunctionLibrary.h"
#include "DeformHarnessExportLibrary.generated.h"

class UAnimSequence;
class UFleshAsset;
class UGeometryCache;
class UMLDeformerAsset;
class UMLDeformerModel;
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

	/** U6/U7: UMLDeformerAsset::Model is protected to Python; this returns UMLDeformerAsset::GetModel(). */
	UFUNCTION(BlueprintCallable, Category = "DeformHarness")
	static UMLDeformerModel* GetMLDeformerModel(UMLDeformerAsset* Asset);

	/** U5: gives the asset a new Neural Morph Model (UMLDeformerAsset::SetModel), replacing any model it has. */
	UFUNCTION(BlueprintCallable, Category = "DeformHarness")
	static bool SetNeuralMorphModel(UMLDeformerAsset* Asset);

	/**
	 * U7: opens the ML Deformer editor for Asset and runs its Train (dialogs suppressed), as the
	 * toolbar's Train Model button does. Needs the full editor (UnrealEditor.exe), not a commandlet.
	 */
	UFUNCTION(BlueprintCallable, Category = "DeformHarness")
	static bool TrainMLDeformer(UMLDeformerAsset* Asset);

	/**
	 * U4: Chaos Flesh ground truth without Epic's (private) Flesh Generator. Spawns, in a transient world,
	 * one actor holding a SkeletalMeshComponent (Mesh, playing Anim) and a FleshComponent (Flesh), plus a
	 * DeformableSolverComponent with fixed time step 1/Fps, NumSubSteps and NumIterations. For frame
	 * F = 0..Loops*NumFrames-1 it poses the skeleton at (F % NumFrames)/Fps and advances the solver one
	 * frame (WriteToSimulation, Simulate, ReadFromSimulation), continuously (no reset between frames or
	 * loops), then reads the surface positions bound to Mesh (GetGeometryCachePositions).
	 * DumpDir non-empty: writes the harness dump (meta.json, rest.f32, frames.f32).
	 * CachePath non-empty (e.g. /Game/DeformHarness/GC_Training): writes a Geometry Cache with
	 * DataflowEditor's SaveGeometryCache, using the flesh component's import-vertex map.
	 */
	UFUNCTION(BlueprintCallable, Category = "DeformHarness")
	static bool SimulateFlesh(USkeletalMesh* Mesh, UFleshAsset* Flesh, UAnimSequence* Anim, int32 NumFrames, float Fps, int32 Loops,
		int32 NumSubSteps, int32 NumIterations, const FString& DumpDir, const FString& CachePath);

	/** Read-only: every group/attribute of the flesh asset's collection with element counts and, for numeric attributes, how many are non-zero; short string groups are listed. Written as JSON to OutPath. */
	UFUNCTION(BlueprintCallable, Category = "DeformHarness")
	static bool DescribeFlesh(UFleshAsset* Flesh, const FString& OutPath);
};
