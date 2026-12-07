#include "DeformHarnessExportLibrary.h"

#include "Animation/AnimSequence.h"
#include "AssetRegistry/AssetRegistryModule.h"
#include "ChaosFlesh/ChaosDeformableSolverComponent.h"
#include "ChaosFlesh/ChaosDeformableSolverGroups.h"
#include "ChaosFlesh/FleshAsset.h"
#include "ChaosFlesh/FleshCollection.h"
#include "ChaosFlesh/FleshComponent.h"
#include "Components/SkeletalMeshComponent.h"
#include "Dataflow/DataflowSimulationGeometryCache.h"
#include "Engine/Engine.h"
#include "Engine/World.h"
#include "GameFramework/Actor.h"
#include "UObject/Package.h"
#include "Editor.h"
#include "MLDeformerAsset.h"
#include "MLDeformerEditorModel.h"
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

// DeformHarnessExport.Build.cs reads SaveGeometryCache's namespace from the installed engine header.
#ifdef DH_SAVEGC_NAMESPACE
namespace DH_SAVEGC_NAMESPACE {}
using namespace DH_SAVEGC_NAMESPACE;
#endif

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
		Component->TickComponent(0.f, LEVELTICK_All, &Component->PrimaryComponentTick);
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

UMLDeformerModel* UDeformHarnessExportLibrary::GetMLDeformerModel(UMLDeformerAsset* Asset)
{
	return Asset ? Asset->GetModel() : nullptr;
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
	// UE 5.8 names the toolkit editor "MLDeformerFrameworkEditor" (older: "MLDeformerEditor"). Accept both.
	if (!Instance || (Instance->GetEditorName() != FName(TEXT("MLDeformerEditor")) && Instance->GetEditorName() != FName(TEXT("MLDeformerFrameworkEditor"))))
	{
		UE_LOG(LogTemp, Error, TEXT("DeformHarness: editor for %s is %s, expected MLDeformerEditor/MLDeformerFrameworkEditor"), *Asset->GetName(), Instance ? *Instance->GetEditorName().ToString() : TEXT("none"));
		return false;
	}
	UE::MLDeformer::FMLDeformerEditorToolkit* Toolkit = static_cast<UE::MLDeformer::FMLDeformerEditorToolkit*>(Instance);
	// Toolkit::Train checks !GetEditorInputInfo()->IsEmpty() (MLDeformerEditorToolkit.cpp in the UE 5.8
	// engine source). The editor input info is filled from the runtime model's bone/curve include lists
	// only, and those lists are populated through the editor UI; a programmatically configured asset
	// keeps them empty, so the check fails. Initialize the bone include list from the enabled training
	// input anims first (the same initialization the editor UI offers), then refresh the input info.
	// (FMLDeformerEditorToolkit::GetActiveModel / FMLDeformerEditorModel::InitBoneIncludeListToAnimatedBonesOnly
	// / FMLDeformerEditorModel::UpdateEditorInputInfo, MLDeformerEditorModel.h in UE 5.8.)
	UE::MLDeformer::FMLDeformerEditorModel* EditorModel = Toolkit->GetActiveModel();
	if (!EditorModel)
	{
		UE_LOG(LogTemp, Error, TEXT("DeformHarness: ML Deformer editor has no active editor model"));
		return false;
	}
	EditorModel->InitBoneIncludeListToAnimatedBonesOnly();
	EditorModel->UpdateEditorInputInfo();
	Toolkit->Train(true);
	UE_LOG(LogTemp, Display, TEXT("DeformHarness: Train returned for %s"), *Asset->GetName());
	return true;
}

bool UDeformHarnessExportLibrary::SimulateFlesh(USkeletalMesh* Mesh, UFleshAsset* Flesh, UAnimSequence* Anim, int32 NumFrames, float Fps, int32 Loops,
	int32 NumSubSteps, int32 NumIterations, const FString& DumpDir, const FString& CachePath)
{
	if (!Mesh || !Flesh || !Anim || NumFrames <= 0 || Fps <= 0.f || Loops <= 0 || NumSubSteps <= 0 || NumIterations <= 0 || (DumpDir.IsEmpty() && CachePath.IsEmpty()))
	{
		UE_LOG(LogTemp, Error, TEXT("DeformHarness: bad arguments"));
		return false;
	}
	const float Dt = 1.f / Fps;
	UWorld* World = UWorld::CreateWorld(EWorldType::Editor, false, TEXT("DeformHarnessFlesh"));
	FWorldContext& Context = GEngine->CreateNewWorldContext(EWorldType::Editor);
	Context.SetCurrentWorld(World);
	ON_SCOPE_EXIT
	{
		GEngine->DestroyWorldContext(World);
		World->DestroyWorld(false);
	};

	AActor* Actor = World->SpawnActor<AActor>();
	USkeletalMeshComponent* Skel = NewObject<USkeletalMeshComponent>(Actor, TEXT("Body"));
	Actor->SetRootComponent(Skel);
	Skel->SetSkeletalMeshAsset(Mesh);
	Skel->SetUpdateAnimationInEditor(true);
	Skel->RegisterComponent();
	Skel->SetAnimationMode(EAnimationMode::AnimationSingleNode);
	Skel->SetAnimation(Anim);

	UDeformableSolverComponent* Solver = NewObject<UDeformableSolverComponent>(Actor, TEXT("Solver"));
	// SolverTiming is a UPROPERTY whose C++ access level U0c did not record; set it through reflection.
	FStructProperty* TimingProp = FindFProperty<FStructProperty>(UDeformableSolverComponent::StaticClass(), TEXT("SolverTiming"));
	if (!TimingProp || TimingProp->Struct != FSolverTimingGroup::StaticStruct())
	{
		UE_LOG(LogTemp, Error, TEXT("DeformHarness: UDeformableSolverComponent has no FSolverTimingGroup SolverTiming"));
		return false;
	}
	FSolverTimingGroup* Timing = TimingProp->ContainerPtrToValuePtr<FSolverTimingGroup>(Solver);
	Timing->NumSubSteps = NumSubSteps;
	Timing->NumSolverIterations = NumIterations;
	Timing->FixTimeStep = true;
	Timing->TimeStepSize = Dt;
	Solver->SetupAttachment(Skel);
	Solver->RegisterComponent();

	UFleshComponent* Body = NewObject<UFleshComponent>(Actor, TEXT("Flesh"));
	Body->SetRestCollection(Flesh);
	Body->SetupAttachment(Skel);
	Body->RegisterComponent();
	Body->EnableSimulation(Solver);
	Solver->BuildSimulationProxy();
	if (!Solver->IsSimulating(Body))
	{
		UE_LOG(LogTemp, Error, TEXT("DeformHarness: the solver did not take the flesh component"));
		return false;
	}

	const int32 Total = Loops * NumFrames;
	TArray<TArray<FVector3f>> Positions;
	Positions.Reserve(Total);
	const double Start = FPlatformTime::Seconds();
	for (int32 F = 0; F < Total; ++F)
	{
		Skel->SetPosition((F % NumFrames) * Dt, false);
		Skel->TickAnimation(0.f, false);
		Skel->RefreshBoneTransforms();
		Skel->FinalizeBoneTransform();
		Solver->WriteToSimulation(Dt, false);
		Solver->Simulate(Dt);
		Solver->ReadFromSimulation(Dt, false);
		Positions.Add(Body->GetGeometryCachePositions(Mesh));
		if (Positions.Last().Num() != Positions[0].Num() || Positions[0].Num() == 0)
		{
			UE_LOG(LogTemp, Error, TEXT("DeformHarness: frame %d gave %d surface positions (frame 0: %d)"), F, Positions.Last().Num(), Positions[0].Num());
			return false;
		}
		if (F % 500 == 0)
		{
			UE_LOG(LogTemp, Display, TEXT("DeformHarness: flesh frame %d/%d, %.1f s"), F, Total, FPlatformTime::Seconds() - Start);
		}
	}
	UE_LOG(LogTemp, Display, TEXT("DeformHarness: simulated %d frames in %.1f s"), Total, FPlatformTime::Seconds() - Start);

	if (!DumpDir.IsEmpty())
	{
		TArray<float> Rest;
		LodPositions(Mesh, Rest);
		if (Rest.Num() != Positions[0].Num() * 3)
		{
			UE_LOG(LogTemp, Error, TEXT("DeformHarness: flesh gives %d surface positions, mesh LOD0 has %d vertices"), Positions[0].Num(), Rest.Num() / 3);
			return false;
		}
		TArray<float> Frames;
		Frames.Reserve(int64(Total) * Rest.Num());
		for (const TArray<FVector3f>& Frame : Positions)
		{
			for (const FVector3f& P : Frame)
			{
				Frames.Add(P.X);
				Frames.Add(P.Y);
				Frames.Add(P.Z);
			}
		}
		FPlatformFileManager::Get().GetPlatformFile().CreateDirectoryTree(*DumpDir);
		if (!WriteFloats(FPaths::Combine(DumpDir, TEXT("rest.f32")), Rest) || !WriteFloats(FPaths::Combine(DumpDir, TEXT("frames.f32")), Frames)
			|| !WriteMeta(DumpDir, Rest.Num() / 3, NumFrames, Loops, Fps, FString::Printf(TEXT("Chaos Flesh %s, %s, substeps %d, iterations %d"), *Flesh->GetPathName(), *Anim->GetPathName(), NumSubSteps, NumIterations)))
		{
			return false;
		}
	}
	if (!CachePath.IsEmpty())
	{
		TOptional<TArray<int32>> Map = Body->GetMeshImportVertexMap(*Mesh);
		if (!Map.IsSet())
		{
			UE_LOG(LogTemp, Error, TEXT("DeformHarness: the flesh component has no import-vertex map for %s"), *Mesh->GetName());
			return false;
		}
		TArray<uint32> Imported;
		for (int32 V : Map.GetValue())
		{
			Imported.Add(uint32(V));
		}
		UPackage* Package = CreatePackage(*CachePath);
		UGeometryCache* Cache = NewObject<UGeometryCache>(Package, *FPackageName::GetShortName(CachePath), RF_Public | RF_Standalone);
		SaveGeometryCache(*Cache, Fps, *Mesh, Imported, Positions);
		FAssetRegistryModule::AssetCreated(Cache);
		Package->MarkPackageDirty();
		UE_LOG(LogTemp, Display, TEXT("DeformHarness: wrote %s (%d frames)"), *Cache->GetPathName(), Total);
	}
	return true;
}

namespace
{
	template <typename T>
	bool CountNonZero(const FManagedArrayCollection& C, FName Attr, FName Group, TSharedRef<FJsonObject> Out, const TCHAR* Type)
	{
		const TManagedArray<T>* A = C.FindAttributeTyped<T>(Attr, Group);
		if (!A)
		{
			return false;
		}
		int32 NonZero = 0;
		for (const T& V : A->GetConstArray())
		{
			NonZero += V != T(0) ? 1 : 0;
		}
		Out->SetStringField(TEXT("type"), Type);
		Out->SetNumberField(TEXT("nonZero"), NonZero);
		return true;
	}
}

bool UDeformHarnessExportLibrary::DescribeFlesh(UFleshAsset* Flesh, const FString& OutPath)
{
	const FFleshCollection* C = Flesh ? Flesh->GetCollection() : nullptr;
	if (!C)
	{
		UE_LOG(LogTemp, Error, TEXT("DeformHarness: flesh asset has no collection"));
		return false;
	}
	TSharedRef<FJsonObject> Root = MakeShared<FJsonObject>();
	for (const FName& Group : C->GroupNames())
	{
		TSharedRef<FJsonObject> G = MakeShared<FJsonObject>();
		const int32 Num = C->NumElements(Group);
		G->SetNumberField(TEXT("elements"), Num);
		TSharedRef<FJsonObject> Attrs = MakeShared<FJsonObject>();
		for (const FName& Attr : C->AttributeNames(Group))
		{
			TSharedRef<FJsonObject> A = MakeShared<FJsonObject>();
			if (!CountNonZero<float>(*C, Attr, Group, A, TEXT("float")) && !CountNonZero<int32>(*C, Attr, Group, A, TEXT("int32"))
				&& !CountNonZero<bool>(*C, Attr, Group, A, TEXT("bool")))
			{
				if (const TManagedArray<FString>* S = C->FindAttributeTyped<FString>(Attr, Group))
				{
					A->SetStringField(TEXT("type"), TEXT("FString"));
					if (Num <= 16)
					{
						TArray<TSharedPtr<FJsonValue>> Values;
						for (const FString& V : S->GetConstArray())
						{
							Values.Add(MakeShared<FJsonValueString>(V));
						}
						A->SetArrayField(TEXT("values"), Values);
					}
				}
				else
				{
					A->SetStringField(TEXT("type"), TEXT("other"));
				}
			}
			Attrs->SetObjectField(Attr.ToString(), A);
		}
		G->SetObjectField(TEXT("attributes"), Attrs);
		Root->SetObjectField(Group.ToString(), G);
	}
	FString Text;
	TSharedRef<TJsonWriter<>> W = TJsonWriterFactory<>::Create(&Text);
	FJsonSerializer::Serialize(Root, W);
	return FFileHelper::SaveStringToFile(Text, *OutPath);
}
