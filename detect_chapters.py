import sys
from scenedetect import SceneManager, open_video
from scenedetect.detectors import ContentDetector

def detect_chapters(video_path):
    video = open_video(video_path)
    scene_manager = SceneManager()
    scene_manager.add_detector(ContentDetector())
    scene_manager.detect_scenes(video)
    scene_list = scene_manager.get_scene_list()
    
    # Calculate scene start times in seconds
    chapters = [scene[0].get_seconds() for scene in scene_list]
    print(chapters)

if __name__ == "__main__":
    detect_chapters(sys.argv[1])
