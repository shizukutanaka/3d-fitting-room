#include "DeformHarnessExportLibrary.h"

#include "Components/SkeletalMeshComponent.h"
#include "Editor.h"
#include "MLDeformerAsset.h"
#include "MLDeformerEditorToolkit.h"
#include "NeuralMorphModel.h"
#include "Subsystems/AssetEditorSubsystem.h"
#include "Dom/JsonObject.h"
#include "GeometryCache.h"
#include "GeometryCacheMeshData.h"
#include "GeometryCacheTrack.h"
#include "HAL/PlatformFileManager.h"
#include "Engine/SkeletalMesh.h"
#include "Misc/EngineVersion.h"
#include "Misc/FileHelper.h"
#include "Misc/Paths.h"
#include "Rendering/SkeletalMeshRenderData.h"
#include "SkeletalRenderPublic.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonWriter.h"

namespace
{
	bool WriteFloats(const FString& Path, const TArray<float>& Data)
	{
		TArray<uint8> Bytes;
		Bytes.Append(reinterpret_cast<const uint8*>(Data.GetData()), Data.Num() * sizeof(float));
		return FFileHelper::SaveArrayToFile(Bytes, *Path);
	}

	bool WriteMeta(const FString& OutDir, int32 VertexCount, int32 FrameCount, int32 Loops, float Fps, const FString& Source)
	{
		TSharedRef<FJsonObject> Meta = MakeShared<FJsonObject>();
		Meta->SetNumberField(TEXT("vertexCount"), VertexCount);
		Meta->SetNumberField(TEXT("frameCount"), FrameCount);
		Meta->SetNumberField(TEXT("loops"), Loops);
		Meta->SetNumberField(TEXT("fps"), Fps);
		Meta->SetStringField(TEXT("units"), TEXT("UE (cm, UE axes)"));
		Meta->SetStringField(TEXT("source"), Source);
		Meta->SetStringField(TEXT("engine"), FEngineVersion::Current().ToString());
		Meta->SetStringField(TEXT("exportedAt"), FDateTime::UtcNow().ToIso8601());
		FString Json;
		TSharedRef<TJsonWriter<>> Writer = TJsonWriterFactory<>::Create(&Json);
		FJsonSerializer::Serialize(Meta, Writer);
		return FFileHelper::SaveStringToFile(Json, *FPaths::Combine(OutDir, TEXT("meta.json")));
	}

	void LodPositions(USkeletalMesh* Mesh, TArray<float>& Out)
	{
		const FSkeletalMeshLODRenderData& Lod = Mesh->GetResourceForRendering()->LODRenderData[0];
		const int32 N = Lod.StaticVertexBuffers.PositionVertexBuffer.GetNumVertices();
		for (int32 V = 0; V < N; ++V)
		{
			const FVector3f P = Lod.StaticVertexBuffers.PositionVertexBuffer.VertexPosition(V);
			Out.Add(P.X);
			Out.Add(P.Y);
			Out.Add(P.Z);
		}
	}

	/** Positions of all tracks at Time, concatenated in track order, each transformed by its track matrix. */
	bool SampleCache(UGeometryCache* Cache, float Time, TArray<float>& Out)
	{
		for (UGeometryCacheTrack* Track : Cache->Tracks)
		{
			FGeometryCacheMeshData Mesh;
			if (!Track || !Track->GetMeshDataAtTime(Time, Mesh))
			{
				return false;
			}
			FMatrix Matrix = FMatrix::Identity;
			int32 SampleIndex = 0;
			Track->UpdateMatrixData(Time, false, SampleIndex, Matrix);
			for (const FVector3f& P : Mesh.Positions)
			{
				const FVector W = Matrix.TransformPosition(FVector(P));
				Out.Add(W.X);
				Out.Add(W.Y);
				Out.Add(W.Z);
			}
		}
		return true;
	}
}

bool UDeformHarnessExportLibrary::ExportGeometryCache(UGeometryCache* Cache, USkeletalMesh* BindPoseMesh, const FString& OutDir, int32 NumFrames, float Fps, int32 Loops)
{
	if (!Cache || !BindPoseMesh || NumFrames <= 0 || Fps <= 0.f || Loops <= 0)
	{
		UE_LOG(LogTemp, Error, TEXT("DeformHarness: bad arguments"));
		return false;
	}
	IPlatformFile& PF = FPlatformFileManager::Get().GetPlatformFile();
	PF.CreateDirectoryTree(*OutDir);
	TArray<float> Rest;
	LodPositions(BindPoseMesh, Rest);
	TArray<float> First;
	if (!SampleCache(Cache, 0.f, First))
	{
		UE_LOG(LogTemp, Error, TEXT("DeformHarness: cannot read Geometry Cache %s"), *Cache->GetName());
		return false;
	}
	if (First.Num() != Rest.Num())
	{
		UE_LOG(LogTemp, Error, TEXT("DeformHarness: cache has %d vertices, bind-pose mesh %d (vertex order cannot match)"), First.Num() / 3, Rest.Num() / 3);
		return false;
	}
	const int32 VertexCount = Rest.Num() / 3;
	TArray<float> Frames;
	Frames.Reserve(int64(Loops) * NumFrames * Rest.Num());
	for (int32 F = 0; F < Loops * NumFrames; ++F)
	{
		TArray<float> One;
		if (!SampleCache(Cache, F / Fps, One) || One.Num() != Rest.Num())
		{
			UE_LOG(LogTemp, Error, TEXT("DeformHarness: frame %d unreadable or topology changed"), F);
			return false;
		}
		Frames.Append(One);
	}
	// rest.f32 = the skeletal mesh bind pose (component space); the harness proves the
	// vertex order by matching it to the GLB, then checks frame alignment against LBS.
	return WriteFloats(FPaths::Combine(OutDir, TEXT("rest.f32")), Rest)
		&& WriteFloats(FPaths::Combine(OutDir, TEXT("frames.f32")), Frames)
		&& WriteMeta(OutDir, VertexCount, NumFrames, Loops, Fps, FString::Printf(TEXT("GeometryCache %s"), *Cache->GetPathName()));
}

bool UDeformHarnessExportLibrary::ExportSkinnedComponent(USkeletalMeshComponent* Component, const FString& OutDir, int32 NumFrames, float Fps)
{
	if (!Component || !Component->GetSkeletalMeshAsset() || NumFrames <= 0 || Fps <= 0.f)
	{
		UE_LOG(LogTemp, Error, TEXT("DeformHarness: bad arguments"));
		return false;
	}
	IPlatformFile& PF = FPlatformFileManager::Get().GetPlatformFile();
	PF.CreateDirectoryTree(*OutDir);

	TArray<float> Rest;
	LodPositions(Component->GetSkeletalMeshAsset(), Rest);
	const int32 VertexCount = Rest.Num() / 3;
	TArray<float> Frames;
	Frames.Reserve(int64(NumFrames) * Rest.Num());
	for (int32 F = 0; F < NumFrames; ++F)
	{
		Component->SetPosition(F / Fps, false);
		Component->TickAnimation(0.f, false);
		Component->RefreshBoneTransforms();
		Component->TickComponent(0.f, LEVELTICK_All, nullptr);
		TArray<FFinalSkinVertex> Skinned;
		Component->GetCPUSkinnedVertices(Skinned, 0);
		if (Skinned.Num() != VertexCount)
		{
			UE_LOG(LogTemp, Error, TEXT("DeformHarness: frame %d gave %d vertices, expected %d"), F, Skinned.Num(), VertexCount);
			return false;
		}
		const FTransform ToWorld = Component->GetComponentTransform();
		for (const FFinalSkinVertex& S : Skinned)
		{
			const FVector W = ToWorld.TransformPosition(FVector(S.Position));
			Frames.Add(W.X);
			Frames.Add(W.Y);
			Frames.Add(W.Z);
		}
	}
	// Rest is in component space; place it like the frames.
	const FTransform ToWorld = Component->GetComponentTransform();
	for (int32 I = 0; I < Rest.Num(); I += 3)
	{
		const FVector W = ToWorld.TransformPosition(FVector(Rest[I], Rest[I + 1], Rest[I + 2]));
		Rest[I] = W.X;
		Rest[I + 1] = W.Y;
		Rest[I + 2] = W.Z;
	}
	return WriteFloats(FPaths::Combine(OutDir, TEXT("rest.f32")), Rest)
		&& WriteFloats(FPaths::Combine(OutDir, TEXT("frames.f32")), Frames)
		&& WriteMeta(OutDir, VertexCount, NumFrames, 1, Fps, FString::Printf(TEXT("SkeletalMeshComponent %s"), *Component->GetPathName()));
}

bool UDeformHarnessExportLibrary::SetNeuralMorphModel(UMLDeformerAsset* Asset)
{
	if (!Asset)
	{
		UE_LOG(LogTemp, Error, TEXT("DeformHarness: no ML Deformer asset"));
		return false;
	}
	Asset->Modify();
	UNeuralMorphModel* Model = NewObject<UNeuralMorphModel>(Asset, NAME_None, RF_Transactional);
	Asset->SetModel(Model);
	Model->Init(Asset);
	Asset->MarkPackageDirty();
	UE_LOG(LogTemp, Display, TEXT("DeformHarness: %s now uses %s"), *Asset->GetName(), *Model->GetClass()->GetName());
	return true;
}

bool UDeformHarnessExportLibrary::TrainMLDeformer(UMLDeformerAsset* Asset)
{
	if (!Asset || !GEditor)
	{
		UE_LOG(LogTemp, Error, TEXT("DeformHarness: no asset or no editor (run UnrealEditor.exe, not -run=pythonscript)"));
		return false;
	}
	UAssetEditorSubsystem* Editors = GEditor->GetEditorSubsystem<UAssetEditorSubsystem>();
	if (!Editors->OpenEditorForAsset(Asset))
	{
		UE_LOG(LogTemp, Error, TEXT("DeformHarness: could not open the ML Deformer editor"));
		return false;
	}
	IAssetEditorInstance* Instance = Editors->FindEditorForAsset(Asset, false);
	if (!Instance || Instance->GetEditorName() != FName(TEXT("MLDeformerEditor")))
	{
		UE_LOG(LogTemp, Error, TEXT("DeformHarness: editor for %s is %s, expected MLDeformerEditor"), *Asset->GetName(), Instance ? *Instance->GetEditorName().ToString() : TEXT("none"));
		return false;
	}
	UE::MLDeformer::FMLDeformerEditorToolkit* Toolkit = static_cast<UE::MLDeformer::FMLDeformerEditorToolkit*>(Instance);
	Toolkit->Train(true);
	UE_LOG(LogTemp, Display, TEXT("DeformHarness: Train returned for %s"), *Asset->GetName());
	return true;
}
